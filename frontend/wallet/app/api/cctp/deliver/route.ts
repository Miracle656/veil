/**
 * Veil delivers USDC sent from another chain, on testnet (docs/CCTP_DEPOSIT.md).
 *
 * POST { sourceDomain, transactionHash }: a burn on the source chain aimed at
 * Stellar through Circle's CctpForwarder. The route asks Circle's attestation
 * service for the message and checks it is a deposit the forwarder can
 * deliver (lib/cctp.ts). Then Veil's testnet fee payer submits
 * CctpForwarder.mint_and_forward and pays its fee. The forwarder mints the
 * USDC and hands it to the address in the burn's hook data.
 *
 * GET { relayer, network, sources: [{ name, domain, fastFeeBps }] }: whether
 * this server delivers, the chains it delivers from, and Circle's current Fast
 * fee for each, null where Circle offers no Fast (the wallet's pages may not
 * call Circle themselves).
 *
 *   202 { status: 'waiting', detail }    not attested yet: ask again
 *   200 { status: 'delivered', hash, recipient, amount, feeXlm }
 *   200 { status: 'already-delivered', recipient, amount }
 *   4xx or 5xx { error }
 *
 * mint_and_forward needs no signature, so the fee payer signs only the fee.
 * The simulation runs in enforce mode to keep it that way.
 *
 * Set CCTP_RELAYER_SECRET_KEY (server only) to a funded testnet account, a
 * different one from the v2 fee payer's so the two never race for a sequence
 * number. Without it the route answers 503.
 */

import { Account, BASE_FEE, Contract, Keypair, Networks, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'

import {
  CCTP_STELLAR_TESTNET,
  IRIS_SANDBOX,
  SOURCE_CHAINS,
  checkDeposit,
  fastFeeBps,
  formatStellarUsdc,
  hexToBytes,
  parseCctpMessage,
} from '@/lib/cctp'
import { createWindowLimiter } from '@/lib/v2/relayPolicy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_FEE_STROOPS = 10_000_000 // 1 XLM
/** The page asks every few seconds while Circle attests, so lookups get a loose limit and deliveries a tight one. */
const LOOKUPS_PER_HOUR = 1_200
const DELIVERIES_PER_HOUR = 30
/** Across everyone: what one testnet fee payer will spend in an hour, at most 1 XLM each. */
const ALL_DELIVERIES_PER_HOUR = 300
const IRIS_TIMEOUT_MS = 10_000
/** A visit asks for every chain's fee, and Circle limits how often it may be asked, so an answer is kept. */
const FEE_KEPT_MS = 5 * 60_000
const FEE_RETRY_MS = 10_000

const testnet = {
  networkPassphrase: Networks.TESTNET,
  rpcUrl: process.env.CCTP_RELAYER_RPC_URL?.trim() || 'https://soroban-testnet.stellar.org',
}
const lookupsByCaller = createWindowLimiter(LOOKUPS_PER_HOUR, 3_600_000)
const deliveriesByCaller = createWindowLimiter(DELIVERIES_PER_HOUR, 3_600_000)
const allDeliveries = createWindowLimiter(ALL_DELIVERIES_PER_HOUR, 3_600_000)

function relayerKey(): Keypair | null {
  const secret = process.env.CCTP_RELAYER_SECRET_KEY?.trim()
  if (!secret) return null
  try {
    return Keypair.fromSecret(secret)
  } catch {
    return null
  }
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const notOffered = () => json({ error: 'Veil is not delivering cross-chain USDC on this server.' }, 503)
const callerOf = (req: Request) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
const short = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text)

const fees = new Map<number, { until: number; bps: Promise<number | null> }>()
/** Circle's Fast fee from `domain`, asked once by everyone who wants it at the same time. */
function feeFrom(domain: number): Promise<number | null> {
  const kept = fees.get(domain)
  if (kept && Date.now() < kept.until) return kept.bps
  const asked = { until: Date.now() + FEE_KEPT_MS, bps: fastFeeBps(domain) }
  fees.set(domain, asked)
  void asked.bps.then((bps) => {
    if (bps === null) asked.until = Date.now() + FEE_RETRY_MS
  })
  return asked.bps
}

export async function GET() {
  const key = relayerKey()
  if (!key) return notOffered()
  const sources = await Promise.all(
    SOURCE_CHAINS.map(async ({ name, domain, fast }) => ({ name, domain, fastFeeBps: fast ? await feeFrom(domain) : null })),
  )
  return json({ relayer: key.publicKey(), network: 'testnet', sources })
}

type IrisMessage = { message?: string; attestation?: string; status?: string; delayReason?: string | null }

/** Circle's view of the burn: its messages, or null if Circle has not seen the transaction yet. */
async function irisMessages(domain: number, transactionHash: string): Promise<IrisMessage[] | null> {
  const res = await fetch(`${IRIS_SANDBOX}/v2/messages/${domain}?transactionHash=${transactionHash}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(IRIS_TIMEOUT_MS),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Circle's attestation service answered ${res.status}.`)
  const body = (await res.json()) as { messages?: IrisMessage[] }
  return Array.isArray(body.messages) ? body.messages : null
}

let queue: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  return next
}

export async function POST(req: Request) {
  const key = relayerKey()
  if (!key) return notOffered()

  const body = (await req.json().catch(() => null)) as { sourceDomain?: unknown; transactionHash?: unknown } | null
  const source = SOURCE_CHAINS.find((s) => s.domain === body?.sourceDomain)
  const hash = typeof body?.transactionHash === 'string' ? body.transactionHash.trim() : ''
  if (!source || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    const domains = SOURCE_CHAINS.map((s) => `${s.domain} (${s.name})`).join(', ')
    return json({ error: `Send { sourceDomain, transactionHash }. The domains are ${domains}.` }, 400)
  }
  const caller = callerOf(req)
  if (!lookupsByCaller.take(caller)) return json({ error: 'Too many requests from here. Try again within the hour.' }, 429)

  let messages: IrisMessage[] | null
  try {
    messages = await irisMessages(source.domain, hash)
  } catch (error: unknown) {
    console.error('[cctp deliver] iris', error instanceof Error ? error.message : error)
    return json({ error: "Circle's attestation service could not be reached. Try again." }, 502)
  }
  if (!messages || messages.length === 0) {
    return json({ status: 'waiting', detail: `Circle has not seen this ${source.name} transaction yet.` }, 202)
  }
  const ready = messages.find((m) => m.status === 'complete' && m.message && m.attestation?.startsWith('0x'))
  if (!ready?.message || !ready.attestation) {
    const reason = messages[0]?.delayReason
    return json({ status: 'waiting', detail: reason ? `Circle is waiting: ${reason}.` : 'Circle has not attested it yet.' }, 202)
  }

  let message: Uint8Array
  let attestation: Uint8Array
  try {
    message = hexToBytes(ready.message)
    attestation = hexToBytes(ready.attestation)
  } catch {
    return json({ error: "Circle's answer could not be read." }, 502)
  }
  let deposit: ReturnType<typeof checkDeposit>
  try {
    deposit = checkDeposit(parseCctpMessage(message))
  } catch {
    return json({ error: 'That transaction is not a CCTP V2 USDC transfer.' }, 422)
  }
  if (!deposit.ok) return json({ error: deposit.reason }, 422)
  const { recipient, units, nonce, expirationLedger } = deposit
  const amount = formatStellarUsdc(units)

  const server = new rpc.Server(testnet.rpcUrl, { allowHttp: testnet.rpcUrl.startsWith('http://') })
  try {
    return await oneAtATime(async () => {
      const payer = await server.getAccount(key.publicKey())
      const sequence = payer.sequenceNumber()
      // A fresh copy each time: building advances an account's sequence number.
      const build = (op: xdr.Operation) =>
        new TransactionBuilder(new Account(payer.accountId(), sequence), {
          fee: BASE_FEE,
          networkPassphrase: testnet.networkPassphrase,
        })
          .addOperation(op)
          .setTimeout(60)
          .build()

      // Delivered already, by Veil or anyone else: the nonce is spent.
      const used = await server.simulateTransaction(
        build(new Contract(CCTP_STELLAR_TESTNET.messageTransmitter).call('is_nonce_used', xdr.ScVal.scvBytes(Buffer.from(hexToBytes(nonce))))),
      )
      if (rpc.Api.isSimulationSuccess(used) && used.result && scValToNative(used.result.retval) === true) {
        return json({ status: 'already-delivered', recipient, amount })
      }
      if (expirationLedger !== null && used.latestLedger > expirationLedger) {
        return json({ error: 'This transfer waited too long to be delivered, so Circle must attest it again.' }, 422)
      }

      const tx = build(
        new Contract(CCTP_STELLAR_TESTNET.forwarder).call(
          'mint_and_forward',
          xdr.ScVal.scvBytes(Buffer.from(message)),
          xdr.ScVal.scvBytes(Buffer.from(attestation)),
        ),
      )
      const sim = await server.simulateTransaction(tx, undefined, 'enforce')
      if (rpc.Api.isSimulationError(sim)) return json({ error: `The network refused the delivery: ${short(sim.error)}` }, 422)
      const prepared = rpc.assembleTransaction(tx, sim).build()
      if (Number(prepared.fee) > MAX_FEE_STROOPS) return json({ error: 'This delivery would cost more than Veil pays for one.' }, 422)
      if (!deliveriesByCaller.take(caller)) return json({ error: 'Too many deliveries from here. Try again within the hour.' }, 429)
      if (!allDeliveries.take('all')) {
        deliveriesByCaller.give(caller)
        return json({ error: 'Veil has delivered as many as it will this hour. Try again later.' }, 429)
      }

      prepared.sign(key)
      const sent = await server.sendTransaction(prepared)
      if (sent.status !== 'PENDING') return json({ error: `The network did not accept the delivery (${sent.status}).` }, 502)
      const done = await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 })
      if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
        return json({ error: `The delivery did not succeed (${done.status}).`, hash: sent.hash }, 502)
      }
      const feeXlm = Number(done.resultXdr.feeCharged().toString()) / 10_000_000
      return json({ status: 'delivered', hash: sent.hash, recipient, amount, feeXlm })
    })
  } catch (error: unknown) {
    console.error('[cctp deliver]', error instanceof Error ? error.message : error)
    return json({ error: 'The network could not be reached. Try again.' }, 502)
  }
}
