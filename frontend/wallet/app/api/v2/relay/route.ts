/**
 * Veil's fee payer for v2 wallets, on testnet (docs/V2_FEE_RELAY.md).
 *
 * POST { func, auth }: one contract call (base64 HostFunction XDR) and its
 * signed authorizations (base64 SorobanAuthorizationEntry XDR). If it is a
 * call Veil pays for (lib/v2/relayPolicy.ts), the fee payer becomes the
 * transaction's source, pays the fee and submits it. The answer is the
 * transaction's hash, the fee charged and the call's return value.
 *
 * GET: the fee payer's address and the most it pays for one call, so the
 * wallet can simulate with the right source before it signs.
 *
 * The fee payer authorises nothing. Authorizations that borrow the
 * transaction's source are refused before simulation. The simulation runs in
 * enforce mode, so a call that needs a signature it was not given fails
 * instead of having one recorded for it.
 *
 * Set V2_RELAYER_SECRET_KEY (server only, no NEXT_PUBLIC_ prefix) to a funded
 * testnet account. Without it the route answers 503 and the v2 test page pays
 * from its own throwaway test account, as before.
 */

import { Address, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk'

import { V2_TESTNET } from '@/lib/v2/config'
import { createWindowLimiter, planRelay, testnetTokens, type RelayKind } from '@/lib/v2/relayPolicy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const STROOPS_PER_XLM = 10_000_000
/**
 * The most the fee payer pays for one call. Creating a wallet costs far more
 * than using one: it pays rent on the wallet's keys, the ML-DSA-65 public key
 * alone being 1,952 bytes.
 */
const MAX_FEE_STROOPS: Record<RelayKind, number> = {
  'create-wallet': 20 * STROOPS_PER_XLM,
  'wallet-call': 2 * STROOPS_PER_XLM,
  send: 2 * STROOPS_PER_XLM,
}
const CALLS_PER_HOUR = 60
const WALLETS_PER_HOUR = 5
/** The most this server instance spends in a day, on everyone's calls together. */
const DAILY_BUDGET_STROOPS = 1_000 * STROOPS_PER_XLM
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** Base64 XDR, generous for a passkey plus an ML-DSA-65 signature. */
const MAX_XDR_CHARS = 64_000
const MAX_AUTH_SENT = 16

const callsByCaller = createWindowLimiter(CALLS_PER_HOUR, HOUR_MS)
const walletsByCaller = createWindowLimiter(WALLETS_PER_HOUR, HOUR_MS)
const budget = createWindowLimiter(DAILY_BUDGET_STROOPS, DAY_MS)

// Testnet only, like the v2 wallet itself. Not read from lib/network, which
// loads the client SDK.
const testnet = {
  networkPassphrase: Networks.TESTNET,
  rpcUrl: process.env.V2_RELAYER_RPC_URL?.trim() || 'https://soroban-testnet.stellar.org',
}
const scope = {
  factory: V2_TESTNET.factory,
  tokens: testnetTokens(testnet.networkPassphrase),
  recipientList: V2_TESTNET.recipientAllowlistPolicy,
}

function relayerKey(): Keypair | null {
  const secret = process.env.V2_RELAYER_SECRET_KEY?.trim()
  if (!secret) return null
  try {
    return Keypair.fromSecret(secret)
  } catch {
    return null
  }
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

const notOffered = () => json({ error: 'Veil is not paying fees on this server.' }, 503)

const callerOf = (req: Request) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'

const xlm = (stroops: number) => stroops / STROOPS_PER_XLM

export async function GET() {
  const key = relayerKey()
  if (!key) return notOffered()
  return json({
    relayer: key.publicKey(),
    network: 'testnet',
    maxFeeXlm: xlm(MAX_FEE_STROOPS.send),
    maxCreateFeeXlm: xlm(MAX_FEE_STROOPS['create-wallet']),
  })
}

type Decoded = { func: xdr.HostFunction; auth: xdr.SorobanAuthorizationEntry[] }

function decode(body: unknown): Decoded | null {
  if (!body || typeof body !== 'object') return null
  const { func, auth } = body as { func?: unknown; auth?: unknown }
  if (typeof func !== 'string' || func.length > MAX_XDR_CHARS) return null
  if (!Array.isArray(auth) || auth.length > MAX_AUTH_SENT) return null
  if (!auth.every((entry) => typeof entry === 'string' && entry.length <= MAX_XDR_CHARS)) return null
  try {
    return {
      func: xdr.HostFunction.fromXDR(func, 'base64'),
      // Array.from makes the list in this module's realm. The XDR writer checks
      // `instanceof Array`, which an array parsed by another realm (as in a
      // test runner) fails.
      auth: Array.from(auth as string[], (entry) => xdr.SorobanAuthorizationEntry.fromXDR(entry, 'base64')),
    }
  } catch {
    return null
  }
}

/** True when `address` is a contract running the v2 wallet's Wasm. */
async function isVeilWallet(server: rpc.Server, address: string): Promise<boolean> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(address).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  )
  const { entries } = await server.getLedgerEntries(key)
  const data = entries[0]?.val
  if (!data) return false
  const executable = data.contractData().val().instance().executable()
  return (
    executable.switch().value === xdr.ContractExecutableType.contractExecutableWasm().value &&
    executable.wasmHash().toString('hex') === V2_TESTNET.accountWasmHash
  )
}

// One transaction at a time per instance: each takes the fee payer's next
// sequence number.
let queue: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  return next
}

const short = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text)

export async function POST(req: Request) {
  const key = relayerKey()
  if (!key) return notOffered()

  const call = decode(await req.json().catch(() => null))
  if (!call) {
    return json({ error: 'Send { func, auth }: one contract call and its signed authorizations, as base64 XDR.' }, 400)
  }
  const plan = planRelay(call.func, call.auth, scope)
  if (!plan.ok) return json({ error: plan.reason }, 403)

  const caller = callerOf(req)
  if (!callsByCaller.take(caller)) return json({ error: 'Too many calls from here. Try again within the hour.' }, 429)
  if (plan.kind === 'create-wallet' && !walletsByCaller.take(caller)) {
    return json({ error: 'Too many new wallets from here. Try again within the hour.' }, 429)
  }

  const server = new rpc.Server(testnet.rpcUrl, { allowHttp: testnet.rpcUrl.startsWith('http://') })
  try {
    for (const wallet of plan.wallets) {
      if (!(await isVeilWallet(server, wallet))) {
        return json({ error: 'Only Veil v2 wallets may sign a call Veil pays for.' }, 403)
      }
    }

    return await oneAtATime(async () => {
      const source = await server.getAccount(key.publicKey())
      const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: testnet.networkPassphrase })
        .addOperation(Operation.invokeHostFunction({ func: call.func, auth: call.auth }))
        .setTimeout(60)
        .build()
      const sim = await server.simulateTransaction(tx, undefined, 'enforce')
      if (rpc.Api.isSimulationError(sim)) return json({ error: `The network refused this call: ${short(sim.error)}` }, 422)

      const prepared = rpc.assembleTransaction(tx, sim).build()
      // What is signed must still be only the wallets' own authorizations.
      const sent = (prepared.operations[0] as Operation.InvokeHostFunction).auth ?? []
      if (!planRelay(call.func, sent, scope).ok) return json({ error: 'The call changed while it was prepared.' }, 422)

      const fee = Number(prepared.fee)
      const most = MAX_FEE_STROOPS[plan.kind]
      if (fee > most) {
        return json({ error: `This call would cost up to ${xlm(fee)} XLM, more than the ${xlm(most)} XLM Veil pays for it.` }, 422)
      }
      if (!budget.take('all', fee)) return json({ error: "Veil's fee payer has spent today's budget. Try again tomorrow." }, 429)

      prepared.sign(key)
      const submitted = await server.sendTransaction(prepared)
      if (submitted.status !== 'PENDING') {
        budget.give('all', fee)
        return json({ error: `The network did not accept the transaction (${submitted.status}).` }, 502)
      }
      const done = await server.pollTransaction(submitted.hash, { attempts: 30, sleepStrategy: () => 1000 })
      if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
        return json({ error: `The transaction did not succeed (${done.status}).`, hash: submitted.hash }, 502)
      }
      const charged = Number(done.resultXdr.feeCharged().toString())
      budget.give('all', Math.max(0, fee - charged))
      return json({
        hash: submitted.hash,
        feeXlm: xlm(charged),
        txBytes: prepared.toEnvelope().toXDR().length,
        returnValue: done.returnValue?.toXDR('base64') ?? null,
      })
    })
  } catch (error: unknown) {
    console.error('[v2 relay]', error instanceof Error ? error.message : error)
    return json({ error: 'The network could not be reached. Try again.' }, 502)
  }
}
