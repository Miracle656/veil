/**
 * Veil delivers USDC sent from another chain (docs/CCTP_DEPOSIT.md), on
 * testnet or mainnet: `?network=testnet|mainnet`, testnet when left out.
 *
 * POST { sourceDomain, transactionHash, walletKey?, wallet? }: a burn on the source
 * chain aimed at Stellar through Circle's CctpForwarder. The route asks
 * Circle's attestation service for the message and checks it is a deposit the
 * forwarder can deliver (lib/cctp.ts). Then Veil's fee payer on that network
 * submits CctpForwarder.mint_and_forward and pays its fee. The forwarder mints
 * the USDC and hands it to the address in the burn's hook data.
 *
 *   202 { status: 'waiting', detail }    not attested yet: ask again
 *   200 { status: 'delivered', hash, recipient, amount, feeXlm }
 *   200 { status: 'already-delivered', recipient, amount }
 *   4xx or 5xx { error, code? }          400 code 'bad-network' for any other ?network=
 *
 * GET { relayer, network, sources: [{ name, domain, fastFeeBps }] }: whether
 * this server delivers, the chains it delivers from, and Circle's current Fast
 * fee for each, null where Circle offers no Fast (the wallet's pages may not
 * call Circle themselves).
 *
 * On mainnet Veil delivers only transfers of 1 USDC or more (422, code
 * 'below-minimum'), from the chains CCTP_MAINNET_CHAINS names (Base alone when
 * it is not set), and only to two kinds of address (checkRecipient in
 * lib/cctp.ts), never to a muxed one (M…). Any other is refused: 422, code
 * 'recipient-refused'.
 *
 *   a Veil wallet (C…) that is there and that Veil can sign for;
 *   a spending account (G…) that can be paid Circle's USDC now, when the request
 *   names such a wallet as `wallet`, with a passkey it answers to. When only the
 *   account stands in the way the code says how: 'no-account' it is not on
 *   Stellar, 'usdc-off' it has no trustline for that USDC, 'usdc-blocked' the
 *   trustline is not fully authorised, 'usdc-full' it has no room left. It is
 *   read again before each delivery, and once more when one fails, so nothing is
 *   sent to an account that cannot take it, and the transfer can be asked for again.
 *   When a delivery failed before, the answer says so too, with `retryAt` after one.
 *   The wallet and the passkey named are public, and the ledger does not say which
 *   account goes with which wallet: naming them does not prove that it is theirs.
 *
 * Two more questions are asked there before a burn. `walletKey` is the wallet's
 * passkey public key as hex; it goes in the body, never in the address.
 *
 *   POST { action: 'check-recipient', recipient, walletKey?, wallet?, sourceDomain? }
 *     200 { network, recipient: { address, ok, reason?, setup?, code?, android? } }
 *     `setup`: there is no wallet there yet, and Veil can set it up. `code`:
 *     'android-wallet', 'no-passkey', 'chain-closed' or one of the account's
 *     above, when the address itself is not why. 'android-wallet' is said only
 *     when the wallet answers to `walletKey`. `android`: a yes to a spending
 *     account whose wallet was made in the Android app.
 *   POST { action: 'set-up-wallet', walletKey }
 *     200 { status: 'ready', address, created, hash?, feeXlm? }
 *     The mainnet factory deploys the passkey's own wallet, with Veil's
 *     settings and never the caller's, and the wallet is read back before the
 *     answer. Veil's fee payer pays, at most MAX_SETUP_STROOPS.
 *
 * Both are the web wallet's, so they are answered only to a page at its own
 * address (bringsToMainnet in lib/cctp.ts; 403, code 'wrong-site'), and of the
 * wallets themselves only one made for the web passes. For one made in the
 * Android app the page asks the person first, and goes on only with their yes.
 * A transfer already burned to a wallet is delivered whoever asks, also to one
 * made in the Android app, and the answer then says `android: true`. One already
 * burned to a spending account is delivered when its wallet is named, as above.
 *
 * Whether a mainnet transfer was delivered already is read before the key is
 * needed, so that is answered even without one.
 *
 * Mainnet also stops what would cost Veil for nothing. It is closed (503, code
 * 'closed') while its fee payer holds less than 5 XLM, and sets no wallet up
 * below 8 (503, code 'setup-closed'), so deliveries come first. A transfer
 * whose delivery failed on Stellar is refused for an hour (409, code
 * 'delivery-failed'), and after a second failure until the server restarts
 * (409, code 'delivery-failed-twice'). Only a transaction that failed on chain
 * counts: one the network did not take cost nothing, and is answered 503. An
 * expired Fast transfer is sent back to Circle to attest again, at most once
 * every 10 minutes, and answered 202 waiting. One from a chain that is not
 * open now is answered 503, code 'chain-closed', and can be asked for again.
 *
 * Circle blocks a caller that asks too often, so every call to it goes through
 * a brake, one for each network, and each caller's POSTs through another. Past
 * either the answer is 503, code 'busy': ask again in a few seconds.
 *
 * The fee payer signs only the fee: the simulation runs in enforce mode, and a
 * call that asks for any other signature is refused.
 *
 * Each network has its own fee payer, server only. CCTP_RELAYER_SECRET_KEY is
 * a funded testnet account, a different one from the v2 fee payer's so the
 * two never race for a sequence number. CCTP_MAINNET_RELAYER_SECRET_KEY is a
 * mainnet account used for nothing else. Without a network's key the route
 * answers 503 for that network.
 */

import { Account, BASE_FEE, Contract, Keypair, Networks, StrKey, TransactionBuilder, rpc, scValToNative, xdr, type FeeBumpTransaction, type Transaction } from '@stellar/stellar-sdk'

import {
  BASE_MAINNET,
  CCTP_STELLAR,
  IRIS,
  MAINNET_SOURCE_CHAINS,
  VEIL_WEB_ORIGIN,
  bringsToMainnet,
  checkDeposit,
  checkRecipient,
  fastFeeBps,
  formatStellarUsdc,
  hexToBytes,
  isAccountNeed,
  isStellarAddress,
  mainnetWalletOf,
  parseCctpMessage,
  sourceChains,
  walletSetupCall,
  type CctpNetwork,
  type RecipientCheck,
  type SourceChain,
} from '@/lib/cctp'
import { mainnetUpstreams } from '@/lib/rpcFailover'
import { assembleCall, mostItCosts, signCall } from '@veil/testnet-fees'
import { MAX_TESTNET_FEE_STROOPS, notItsTurn, refillWhenLow } from '@/lib/testnetPayer'
import { createWindowLimiter } from '@/lib/v2/relayPolicy'

import { createBucket, createQueue, createShared } from './brakes'
import { whenFree } from '@/lib/rpcAsk'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The most Veil pays for one delivery. On mainnet 0.2 XLM: a real one was
 * charged about 0.025. Testnet's money has no value, and storage there can
 * cost thousands of times as much (lib/testnetPayer.ts).
 */
const MAX_FEE_STROOPS: Record<CctpNetwork, number> = { testnet: MAX_TESTNET_FEE_STROOPS, mainnet: 2_000_000 }
/** The most Veil pays to set one wallet up. On 22 December 2026 a simulation came to 0.086 XLM, the bid below included. */
const MAX_SETUP_STROOPS = 1_500_000 // 0.15 XLM
/**
 * The inclusion fee bid. Mainnet surge-prices the Soroban lane and refuses the
 * 100-stroop minimum, so it bids what the wallet bids there (sdk/src/fees.ts).
 * The ledger charges the going rate, not the bid.
 */
const INCLUSION_FEE: Record<CctpNetwork, string> = { testnet: BASE_FEE, mainnet: '100000' }
const PASSPHRASE: Record<CctpNetwork, string> = { testnet: Networks.TESTNET, mainnet: Networks.PUBLIC }
/** The page asks every few seconds while Circle attests, so lookups get a loose limit and deliveries a tight one. */
const LOOKUPS_PER_HOUR = 1_200
const DELIVERIES_PER_HOUR = 30
/** Across everyone: what one fee payer will spend in an hour, at most MAX_FEE_STROOPS each. */
const ALL_DELIVERIES_PER_HOUR = 300
/** Wallets set up on mainnet: a person needs one, so a caller gets a few, and everyone together at most 9 XLM a day. */
const SETUPS_PER_DAY = 3
const ALL_SETUPS_PER_DAY = 60
/** How many may be under way or waiting their turn at once, one for each caller. */
const SETUPS_AT_ONCE = 3
const HOUR_MS = 3_600_000
/**
 * Circle takes 40 requests a second, and blocks a caller past that for five
 * minutes. This server instance asks each network's service at most
 * CIRCLE_BURST at once, enough for a visit that wants every chain's fee, and
 * then CIRCLE_PER_SECOND, and as many again about burns Circle has seen.
 */
const CIRCLE_BURST = 15
const CIRCLE_PER_SECOND = 5
/** Each caller's POSTs. The page asks every few seconds. */
const POST_BURST = 6
const POSTS_PER_SECOND = 1
/** How long Circle's answer about a transfer is shared. Shorter than the page waits between questions. */
const LOOKUP_KEPT_MS = 3_000
const IRIS_TIMEOUT_MS = 10_000
const STELLAR_TIMEOUT_MS = 15_000
/** A visit asks for every chain's fee, and Circle limits how often it may be asked, so an answer is kept. */
const FEE_KEPT_MS = 5 * 60_000
const FEE_RETRY_MS = 10_000
/** Mainnet closes below this: the fee payer's 1 XLM reserve and 20 deliveries at the most Veil pays for one. */
const MAINNET_FLOOR_STROOPS = 10_000_000n + 20n * BigInt(MAX_FEE_STROOPS.mainnet) // 5 XLM
/** Below this the server warns, so the fee payer is topped up before mainnet closes, and sets no more wallets up. */
const MAINNET_LOW_STROOPS = 80_000_000n // 8 XLM
/** How long a reading of the mainnet fee payer's balance is kept. */
const BALANCE_KEPT_MS = 60_000
/** The balance is what finds an RPC that answers, so one that does not is soon passed over. */
const BALANCE_TIMEOUT_MS = 5_000
/** How long a mainnet transfer whose delivery failed waits before it is tried again. */
const FAILED_WAIT_MS = HOUR_MS
/** How often an expired mainnet transfer may be sent back to Circle to attest again. */
const REATTEST_EVERY_MS = 10 * 60_000

const TESTNET_RPC_URL = process.env.CCTP_RELAYER_RPC_URL?.trim() || 'https://soroban-testnet.stellar.org'
/** The all-zero account, which nobody can sign for: the source of a read-only simulation. */
const PLACEHOLDER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32))

const now = () => Date.now()
const hourlyLimits = () => ({
  lookupsByCaller: createWindowLimiter(LOOKUPS_PER_HOUR, HOUR_MS, now),
  deliveriesByCaller: createWindowLimiter(DELIVERIES_PER_HOUR, HOUR_MS, now),
  allDeliveries: createWindowLimiter(ALL_DELIVERIES_PER_HOUR, HOUR_MS, now),
})
/** Each network counts on its own. */
const limits = { testnet: hourlyLimits(), mainnet: hourlyLimits() }
const setups = {
  byCaller: createWindowLimiter(SETUPS_PER_DAY, 24 * HOUR_MS, now),
  all: createWindowLimiter(ALL_SETUPS_PER_DAY, 24 * HOUR_MS, now),
}
/** Who has a wallet being set up, or waiting to be. */
const settingUp = new Set<string>()
const circleCalls = createBucket(CIRCLE_BURST, CIRCLE_PER_SECOND)
/**
 * Whether Circle's service for `network` may be asked now. A burn it has
 * `seen` has an allowance of its own to fall back on, so questions about
 * transactions Circle does not know never hold a real transfer up.
 */
const mayAskCircle = (network: CctpNetwork, seen = false) =>
  circleCalls.take(network) || (seen && circleCalls.take(`${network}, seen`))
const posts = createBucket(POST_BURST, POSTS_PER_SECOND)

/** The fee payer on `network`. Its secret stays here: never sent, never logged. */
function relayerKey(network: CctpNetwork): Keypair | null {
  const secret = (
    network === 'mainnet' ? process.env.CCTP_MAINNET_RELAYER_SECRET_KEY : process.env.CCTP_RELAYER_SECRET_KEY
  )?.trim()
  if (!secret) return null
  try {
    return Keypair.fromSecret(secret)
  } catch {
    return null
  }
}

/** Which of mainnetUpstreams() is used. It moves on to the next after a failure. */
let mainnetUpstream = 0

/** The Stellar RPC for `network`. Mainnet's is server side: MAINNET_RPC_URL(S), then the public ones (lib/rpcFailover.ts). */
function rpcUrl(network: CctpNetwork): string | null {
  if (network === 'testnet') return TESTNET_RPC_URL
  const upstreams = mainnetUpstreams()
  return upstreams.length > 0 ? upstreams[mainnetUpstream % upstreams.length] : null
}

/**
 * The chains this server delivers from. On mainnet those whose domains
 * CCTP_MAINNET_CHAINS lists ("6,0,3"), or Base alone when it is not set. A
 * number that is not one of Veil's chains opens nothing.
 */
function openChains(network: CctpNetwork): readonly SourceChain[] {
  if (network === 'testnet') return sourceChains(network)
  const setting = process.env.CCTP_MAINNET_CHAINS?.trim()
  if (!setting) return [BASE_MAINNET]
  const domains = setting.split(',').map((domain) => domain.trim())
  return MAINNET_SOURCE_CHAINS.filter((chain) => domains.includes(String(chain.domain)))
}

/**
 * Stellar at `url`, with a time limit on every call: deliveries go one at a
 * time, so one that is never answered would hold up the rest. The SDK takes no
 * notice of a `timeout` option, so the limit goes on its HTTP client.
 */
function serverAt(url: string, limitMs = STELLAR_TIMEOUT_MS): rpc.Server {
  const server = new rpc.Server(url, { allowHttp: url.startsWith('http://') })
  const { httpClient } = server as unknown as { httpClient: { defaults: { timeout?: number } } }
  httpClient.defaults.timeout = limitMs
  return server
}

/** `?network=`: testnet when it is left out, null when it is neither. */
function networkOf(req: Request): CctpNetwork | null {
  const asked = new URL(req.url).searchParams.get('network')
  if (asked === null) return 'testnet'
  return asked === 'testnet' || asked === 'mainnet' ? asked : null
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const notOffered = (network: CctpNetwork) =>
  network === 'testnet'
    ? json({ error: 'Veil is not delivering cross-chain USDC on this server.' }, 503)
    : json({ error: 'Veil is not delivering cross-chain USDC to Stellar mainnet on this server.', network, code: 'closed' }, 503)
/** Nothing is wrong with the question: it can be asked again in a few seconds. */
const busy = () => json({ error: 'Veil is busy just now. Try again in a few seconds.', code: 'busy' }, 503)
const tooMany = () => json({ error: 'Too many requests from here. Try again within the hour.' }, 429)
const wrongSite = () => json({ error: `On mainnet, Veil brings USDC in only at ${VEIL_WEB_ORIGIN}.`, code: 'wrong-site' }, 403)
const badNetwork = () => json({ error: 'Ask with ?network=testnet or ?network=mainnet.', code: 'bad-network' }, 400)
const callerOf = (req: Request) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
const short = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text)
const unreachable = (network: CctpNetwork, error: unknown) => {
  if (network === 'mainnet') {
    mainnetUpstream += 1
    // So the next request reads it at the RPC it will use, and joins no read made at the one left behind.
    balances.clear()
  }
  console.error('[cctp deliver]', network, error instanceof Error ? error.message : error)
  return json({ error: 'The network could not be reached. Try again.' }, 502)
}

const fees = new Map<string, { until: number; bps: Promise<number | null> }>()
/**
 * Circle's Fast fee from `domain` to Stellar `network`, asked once by everyone
 * who wants it at the same time. While Circle may not be asked it is the last
 * one known.
 */
function feeFrom(network: CctpNetwork, domain: number): Promise<number | null> {
  const id = `${network}:${domain}`
  const kept = fees.get(id)
  if (kept && Date.now() < kept.until) return kept.bps
  if (!mayAskCircle(network)) return kept?.bps ?? Promise.resolve(null)
  const asked = { until: Date.now() + FEE_KEPT_MS, bps: fastFeeBps(domain, network) }
  fees.set(id, asked)
  void asked.bps.then((bps) => {
    if (bps === null) asked.until = Date.now() + FEE_RETRY_MS
  })
  return asked.bps
}

// ---- Mainnet's fee payer ----

/** The account's XLM in stroops, or null when it does not exist. Warns when it runs low. */
async function readBalance(account: string, server: rpc.Server): Promise<bigint | null> {
  const accountId = Keypair.fromPublicKey(account).xdrAccountId()
  const { entries } = await server.getLedgerEntries(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })))
  const entry = entries.find((e) => e.val.switch().value === xdr.LedgerEntryType.account().value)
  const stroops = entry ? BigInt(entry.val.account().balance().toString()) : null
  if (stroops === null) console.warn('[cctp deliver] the mainnet fee payer', account, 'does not exist, so mainnet is closed')
  else if (stroops < MAINNET_LOW_STROOPS) {
    console.warn('[cctp deliver] the mainnet fee payer', account, 'holds', Number(stroops) / 10_000_000, 'XLM; below 5 mainnet closes')
  }
  return stroops
}

const balances = new Map<string, { until: number; stroops: Promise<bigint | null> }>()
/** The mainnet fee payer's balance, read at `url` once for everyone who asks within BALANCE_KEPT_MS. A failed read is not kept. */
function payerBalance(account: string, url: string): Promise<bigint | null> {
  const kept = balances.get(account)
  if (kept && Date.now() < kept.until) return kept.stroops
  const read = { until: Date.now() + BALANCE_KEPT_MS, stroops: readBalance(account, serverAt(url, BALANCE_TIMEOUT_MS)) }
  balances.set(account, read)
  void read.stroops.catch(() => {
    if (balances.get(account) === read) balances.delete(account)
  })
  return read.stroops
}

/**
 * Why mainnet delivers nothing now, or null when it may: no RPC to use or no
 * chain open (503), a fee payer that is missing or below the floor (503), or
 * one whose balance no RPC gives (502). Without a key only the first two are
 * looked at.
 *
 * Every mainnet request comes through here first. So an RPC that is down, or
 * whose plan has run out, is passed over here, for the rest of the request too.
 * One that dies later on still fails the requests that are at it (502).
 */
async function mainnetClosed(key: Keypair | null): Promise<Response | null> {
  const upstreams = mainnetUpstreams().length
  if (upstreams === 0 || openChains('mainnet').length === 0) return notOffered('mainnet')
  if (!key) return null
  for (let left = upstreams; ; left -= 1) {
    const used = mainnetUpstream
    try {
      const stroops = await payerBalance(key.publicKey(), rpcUrl('mainnet')!)
      return stroops !== null && stroops >= MAINNET_FLOOR_STROOPS ? null : notOffered('mainnet')
    } catch (error: unknown) {
      if (left <= 1) return unreachable('mainnet', error)
      // Others may have asked it at the same time: they move on together, by one.
      if (mainnetUpstream === used) mainnetUpstream += 1
      // By its place in the list, never the URL: a configured one carries its key.
      console.warn('[cctp deliver] mainnet RPC', used % upstreams, 'gave no balance, so the next is asked:', error instanceof Error ? error.message : error)
    }
  }
}

// ---- Mainnet transfers that failed or expired ----

type Failed = { count: number; at: number; hash: string }
/** Mainnet transfers whose delivery failed on Stellar, by nonce. Kept in memory: a restart forgets them. */
const failures = new Map<string, Failed>()

const FAILED_ONCE = 'Veil tried to deliver this transfer and it failed on Stellar.'
const FAILED_TWICE =
  'Veil tried twice to deliver this transfer and it failed on Stellar both times, so Veil will not try it again by itself.'
const retryAt = ({ at }: Failed) => new Date(at + FAILED_WAIT_MS).toISOString()

/** The refusal for a transfer that failed `count` times, the last at `at`, as the transaction `hash`. */
function failedRefusal(failed: Failed): Response {
  const { count, hash } = failed
  if (count >= 2) return json({ error: FAILED_TWICE, code: 'delivery-failed-twice', hash }, 409)
  return json({ error: FAILED_ONCE, code: 'delivery-failed', hash, retryAt: retryAt(failed) }, 409)
}

/** The failures for which a mainnet transfer is not tried now, or null when it may be. */
function heldBack(nonce: string): Failed | null {
  const failed = failures.get(nonce)
  return !failed || (failed.count < 2 && Date.now() >= failed.at + FAILED_WAIT_MS) ? null : failed
}

/** Why a mainnet transfer that failed before is not tried now, or null when it may be. */
function failedBefore(nonce: string): Response | null {
  const failed = heldBack(nonce)
  return failed && failedRefusal(failed)
}

/** Remember that delivering mainnet transfer `nonce` failed, as `hash`, and say so. */
function deliveryFailed(nonce: string, hash: string, status: string): Response {
  const failed = { count: (failures.get(nonce)?.count ?? 0) + 1, at: Date.now(), hash }
  failures.set(nonce, failed)
  console.error('[cctp deliver] a mainnet delivery failed', status, hash, 'failures for this transfer:', failed.count)
  return failedRefusal(failed)
}

/** The refusals that say the fee payer itself cannot pay. */
const CANNOT_PAY = ['txInsufficientBalance', 'txNoAccount']

/**
 * The answer when mainnet did not take a transaction sent to it. Nothing
 * reached the ledger and nothing was paid, so it counts against nobody: the
 * network or the fee payer was busy, or the fee payer cannot pay, and then its
 * balance is read again before mainnet opens.
 */
function notTaken(sent: rpc.Api.SendTransactionResponse, payer: string): Response {
  const why = sent.errorResult?.result().switch().name ?? sent.status
  console.error('[cctp deliver] mainnet did not take a transaction', why, sent.hash)
  if (!CANNOT_PAY.includes(why)) return busy()
  balances.delete(payer)
  return notOffered('mainnet')
}

/** When each expired mainnet transfer was last sent back to Circle, by nonce. */
const reattested = new Map<string, number>()

/**
 * Ask Circle to attest an expired mainnet transfer again, at most once every
 * REATTEST_EVERY_MS: POST /v2/reattest/{nonce}, no body
 * (developers.circle.com/api-reference/cctp/all/reattest-message). The new
 * attestation comes back through GET /v2/messages, so the page waits for it.
 */
async function attestAgain(nonce: string): Promise<Response> {
  const last = reattested.get(nonce)
  if (last === undefined || Date.now() - last >= REATTEST_EVERY_MS) {
    if (!mayAskCircle('mainnet', true)) return busy()
    reattested.set(nonce, Date.now())
    try {
      const res = await fetch(`${IRIS.mainnet}/v2/reattest/${nonce}`, {
        method: 'POST',
        cache: 'no-store',
        signal: AbortSignal.timeout(IRIS_TIMEOUT_MS),
      })
      if (!res.ok) console.error('[cctp deliver] reattest answered', res.status)
    } catch (error: unknown) {
      console.error('[cctp deliver] reattest', error instanceof Error ? error.message : error)
    }
  }
  return json({ status: 'waiting', detail: 'This transfer waited too long to be delivered, so Circle is attesting it again.' }, 202)
}

export async function GET(req: Request) {
  const network = networkOf(req)
  if (!network) return badNetwork()
  const key = relayerKey(network)
  const url = rpcUrl(network)
  if (!key || !url) return notOffered(network)
  if (network === 'mainnet') {
    const closed = await mainnetClosed(key)
    if (closed) return closed
  }
  const sources = await Promise.all(
    openChains(network).map(async ({ name, domain, fast }) => ({
      name,
      domain,
      fastFeeBps: fast ? await feeFrom(network, domain) : null,
    })),
  )
  return json({ relayer: key.publicKey(), network, sources })
}

type IrisMessage = { message?: string; attestation?: string; status?: string; delayReason?: string | null }

/** Circle's answers about burns, by network, domain and transaction. */
const lookups = createShared<IrisMessage[] | null>(LOOKUP_KEPT_MS)
/** The burns Circle has seen, named as `lookups` names them. */
const seenBurns = new Set<string>()
/** irisMessages, asked once by everyone who wants it at the same time. Null when Circle may not be asked now. */
function burnAt(network: CctpNetwork, domain: number, hash: string): Promise<IrisMessage[] | null> | null {
  const id = `${network}:${domain}:${hash.toLowerCase()}`
  const recent = lookups.recent(id)
  if (recent) return recent
  if (!mayAskCircle(network, seenBurns.has(id))) return null
  return lookups.ask(id, async () => {
    const messages = await irisMessages(network, domain, hash)
    if (messages?.length) seenBurns.add(id)
    return messages
  })
}

/** Circle's view of the burn: its messages, or null if Circle has not seen the transaction yet. */
async function irisMessages(network: CctpNetwork, domain: number, transactionHash: string): Promise<IrisMessage[] | null> {
  const res = await fetch(`${IRIS[network]}/v2/messages/${domain}?transactionHash=${transactionHash}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(IRIS_TIMEOUT_MS),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Circle's attestation service answered ${res.status}.`)
  const body = (await res.json()) as { messages?: IrisMessage[] }
  return Array.isArray(body.messages) ? body.messages : null
}

/**
 * One transaction at a time on each network: each takes its fee payer's next
 * sequence number. Deliveries go ahead of wallets waiting to be set up.
 */
const queues = { testnet: createQueue(), mainnet: createQueue() }

/** One call from `source`, to simulate or to send. */
const transaction = (network: CctpNetwork, source: Account, op: xdr.Operation) =>
  new TransactionBuilder(source, { fee: INCLUSION_FEE[network], networkPassphrase: PASSPHRASE[network] })
    .addOperation(op)
    .setTimeout(60)
    .build()

/** A simulation of is_nonce_used that answered true: delivered already, by Veil or anyone else. */
const saysUsed = (sim: rpc.Api.SimulateTransactionResponse) =>
  rpc.Api.isSimulationSuccess(sim) && !!sim.result && scValToNative(sim.result.retval) === true

/** `nonce` is that of the transfer, when it is one that Veil will not deliver there now. */
const refusedRecipient = (recipient: string, { reason, setup, code }: Extract<RecipientCheck, { ok: false }>, nonce?: string) => {
  const body = { error: reason, code: code ?? 'recipient-refused', recipient, setup }
  if (!isAccountNeed(code)) return json(body, 422)
  // Only a transfer that has left already is refused here for what its account needs.
  const failed = nonce === undefined ? null : heldBack(nonce)
  if (failed && failed.count >= 2) return json({ ...body, error: `${FAILED_TWICE} ${reason} Circle keeps your transfer.` }, 422)
  const kept = `${reason} Nothing is lost: Circle keeps your transfer, and Veil can deliver it once the account can take it.`
  return json(failed ? { ...body, error: `${FAILED_ONCE} ${kept}`, retryAt: retryAt(failed) } : { ...body, error: kept }, 422)
}

type Asked = {
  action?: unknown
  sourceDomain?: unknown
  transactionHash?: unknown
  recipient?: unknown
  walletKey?: unknown
  wallet?: unknown
}

/** Asked before a burn on mainnet: whether Veil will deliver to this address, from this chain. */
async function recipientAnswer(body: Asked, walletKey: string | null, wallet: string | null, url: string): Promise<Response> {
  const { recipient, sourceDomain } = body
  if (typeof recipient !== 'string' || !isStellarAddress(recipient)) {
    return json({ error: 'That recipient is not a Stellar address.' }, 400)
  }
  try {
    const open = sourceDomain === undefined || openChains('mainnet').some((chain) => chain.domain === sourceDomain)
    const verdict: RecipientCheck = open
      ? await checkRecipient(recipient, 'mainnet', serverAt(url), walletKey, false, { wallet })
      : { ok: false, reason: 'Veil is not taking deposits from that chain right now.', code: 'chain-closed' }
    return json({ network: 'mainnet', recipient: { address: recipient, ...verdict } })
  } catch (error: unknown) {
    return unreachable('mainnet', error)
  }
}

/** Set up the mainnet wallet of the passkey `walletKey`, if it is not there yet, and say what is there. */
async function setUpWallet(caller: string, key: Keypair, walletKey: string | null, url: string): Promise<Response> {
  const address = walletKey ? mainnetWalletOf(walletKey) : null
  if (!walletKey || !address) {
    const error = "Send { action: 'set-up-wallet', walletKey }: the wallet's passkey public key, 65 bytes as hex."
    return json({ error, code: 'bad-wallet-key' }, 400)
  }
  const server = serverAt(url)
  /** Whether a transaction was sent, so that it counts against the limits. */
  let counts = false
  /** What is at the address, read from the ledger: ready, a refusal, or null when there is nothing. */
  const there = async (made?: { hash: string; feeXlm: number }) => {
    const verdict = await checkRecipient(address, 'mainnet', server, walletKey)
    if (verdict.ok) return json({ status: 'ready', address, created: made !== undefined, ...made })
    return verdict.setup ? null : refusedRecipient(address, verdict)
  }
  const failed = (why: string) => {
    console.error('[cctp deliver] a wallet was not set up', address, short(why))
    return json({ error: 'Veil could not set your wallet up on Stellar. Try again in a few minutes.', code: 'setup-failed' }, 502)
  }
  const paused = () =>
    json({ error: 'Veil is not setting up new wallets on Stellar mainnet right now. Try again later.', code: 'setup-closed' }, 503)
  const setUpNow = async () => {
    // It may have been set up just ahead in the queue.
    const since = await there()
    if (since) return since

    const payer = await server.getAccount(key.publicKey())
    const tx = transaction('mainnet', payer, walletSetupCall(walletKey))
    const sim = await whenFree(() => server.simulateTransaction(tx, undefined, 'enforce'))
    // It may have been set up meanwhile, so look before calling it a failure.
    if (rpc.Api.isSimulationError(sim)) return (await there()) ?? failed(sim.error)
    // Only the fee payer's signature on the fee, and only this wallet.
    if (!sim.result || sim.result.auth.length > 0) return failed('the call asks for a signature')
    if (scValToNative(sim.result.retval) !== address) return failed('the factory answered with another address')
    const prepared = rpc.assembleTransaction(tx, sim).build()
    if (Number(prepared.fee) > MAX_SETUP_STROOPS) {
      console.error('[cctp deliver] setting a wallet up would cost', prepared.fee, 'stroops, more than Veil pays')
      return paused()
    }

    prepared.sign(key)
    // It counts from here on, unless the network says it did not take it.
    counts = true
    const sent = await server.sendTransaction(prepared)
    if (sent.status !== 'PENDING') {
      counts = false
      return notTaken(sent, key.publicKey())
    }
    const done = await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 })
    if (done.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const feeXlm = Number(done.resultXdr.feeCharged().toString()) / 10_000_000
      // Read back before saying so. Not there yet: ask again.
      return (await there({ hash: sent.hash, feeXlm })) ?? busy()
    }
    // Failed: it may have been set up meanwhile, so look. Not known yet: it may still land.
    const after = await there()
    if (after) return after
    return done.status === rpc.Api.GetTransactionStatus.FAILED ? failed(`${done.status} ${sent.hash}`) : busy()
  }
  try {
    const already = await there()
    if (already) return already
    if (((await payerBalance(key.publicKey(), url)) ?? 0n) < MAINNET_LOW_STROOPS) return paused()

    // The limits are taken before the queue, which deliveries use too, and given back when nothing is sent.
    if (settingUp.has(caller) || settingUp.size >= SETUPS_AT_ONCE) return busy()
    if (!setups.byCaller.take(caller)) {
      return json({ error: 'Veil has set up as many wallets from here as it will today. Try again tomorrow.' }, 429)
    }
    if (!setups.all.take('all')) {
      setups.byCaller.give(caller)
      return paused()
    }
    settingUp.add(caller)
    try {
      return await queues.mainnet.run(setUpNow, { yields: true })
    } finally {
      settingUp.delete(caller)
      if (!counts) {
        setups.byCaller.give(caller)
        setups.all.give('all')
      }
    }
  } catch (error: unknown) {
    return unreachable('mainnet', error)
  }
}

export async function POST(req: Request) {
  const network = networkOf(req)
  if (!network) return badNetwork()
  const key = relayerKey(network)
  // Testnet answers at once without its key, as it always has. Mainnet first
  // reads whether the transfer was delivered already, which needs no key.
  if (!key && network === 'testnet') return notOffered(network)
  const caller = callerOf(req)
  if (!posts.take(caller)) return busy()
  if (network === 'mainnet') {
    const closed = await mainnetClosed(key)
    if (closed) return closed
  }

  const limit = limits[network]
  const sources = openChains(network)
  const body = (await req.json().catch(() => null)) as Asked | null
  const walletKey = typeof body?.walletKey === 'string' ? body.walletKey.trim() : null
  /** The Veil wallet a spending account goes with. */
  const wallet = typeof body?.wallet === 'string' ? body.wallet.trim() : null
  if (network === 'mainnet' && (body?.action === 'check-recipient' || body?.action === 'set-up-wallet')) {
    if (!bringsToMainnet(req.headers.get('origin'))) return wrongSite()
    const url = rpcUrl(network)
    if (!key || !url) return notOffered(network)
    if (!limit.lookupsByCaller.take(caller)) return tooMany()
    return body.action === 'check-recipient' ? recipientAnswer(body, walletKey, wallet, url) : setUpWallet(caller, key, walletKey, url)
  }

  const source = sources.find((s) => s.domain === body?.sourceDomain)
  const hash = typeof body?.transactionHash === 'string' ? body.transactionHash.trim() : ''
  const isHash = /^0x[0-9a-fA-F]{64}$/.test(hash)
  if (!source && isHash && network === 'mainnet') {
    // One Veil knows and has closed, perhaps with this transfer on its way.
    const closed = MAINNET_SOURCE_CHAINS.find((chain) => chain.domain === body?.sourceDomain)
    if (closed) {
      const error =
        `Veil is not delivering from ${closed.name} right now. Nothing is lost: Circle keeps your transfer, ` +
        `and Veil can deliver it once ${closed.name} is open again.`
      return json({ error, code: 'chain-closed' }, 503)
    }
  }
  if (!source || !isHash) {
    const domains = sources.map((s) => `${s.domain} (${s.name})`).join(', ')
    return json({ error: `Send { sourceDomain, transactionHash }. The domains are ${domains}.` }, 400)
  }
  if (!limit.lookupsByCaller.take(caller)) return tooMany()

  let messages: IrisMessage[] | null
  try {
    const asked = burnAt(network, source.domain, hash)
    if (!asked) return busy()
    messages = await asked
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
    deposit = checkDeposit(parseCctpMessage(message), network)
  } catch {
    return json({ error: 'That transaction is not a CCTP V2 USDC transfer.' }, 422)
  }
  if (!deposit.ok) return json({ error: deposit.reason, code: deposit.code }, 422)
  const { recipient, units, nonce, expirationLedger } = deposit
  const amount = formatStellarUsdc(units)
  // Circle's minter refuses a message from its expiration ledger on, and a transaction
  // lands a ledger or two after the latest, so mainnet stops two ledgers early.
  const early = network === 'mainnet' ? 2 : -1
  const expired = (latestLedger: number) => expirationLedger !== null && latestLedger + early >= expirationLedger

  const url = rpcUrl(network)
  if (!url) return notOffered(network)
  const server = serverAt(url)
  const circle = CCTP_STELLAR[network]
  /** The recipient is a wallet made in the Android app, on mainnet. Left out of the answer otherwise. */
  let android: true | undefined
  const toAccount = StrKey.isValidEd25519PublicKey(recipient)
  /**
   * After a delivery to a spending account has failed: the refusal that says what
   * the account needs, when it cannot take the USDC now. Null when that is not why.
   */
  const accountRefusal = async (): Promise<Response | null> => {
    if (network !== 'mainnet' || !toAccount) return null
    const now = await checkRecipient(recipient, network, server, walletKey, true, { wallet, units }).catch(() => null)
    return now && !now.ok && isAccountNeed(now.code) ? refusedRecipient(recipient, now, nonce) : null
  }
  const alreadyDelivered = () => json({ status: 'already-delivered', recipient, amount, android })
  const isNonceUsed = () =>
    new Contract(circle.messageTransmitter).call('is_nonce_used', xdr.ScVal.scvBytes(Buffer.from(hexToBytes(nonce))))
  try {
    if (network === 'mainnet') {
      const first = await whenFree(() => server.simulateTransaction(transaction(network, new Account(PLACEHOLDER, '0'), isNonceUsed())))
      const used = saysUsed(first)
      // One delivered already is said to be, whatever can be read of its wallet now.
      const reading = checkRecipient(recipient, network, server, used ? null : walletKey, true, used ? {} : { wallet, units })
      const verdict = await (used ? reading.catch(() => null) : reading)
      if (verdict?.ok && !toAccount) android = verdict.android
      if (used) return alreadyDelivered()
      if (verdict && !verdict.ok) return refusedRecipient(recipient, verdict, nonce)
      // Before the failures: a transfer that failed because it expired needs attesting again, not an hour's wait.
      if (key && expired(first.latestLedger)) return await attestAgain(nonce)
      const failed = failedBefore(nonce)
      if (failed) return failed
    }
    if (!key) return notOffered(network)

    return await queues[network].run(async () => {
      const payer = await server.getAccount(key.publicKey())
      const sequence = payer.sequenceNumber()
      // A fresh copy each time: building advances an account's sequence number.
      const build = (op: xdr.Operation) => transaction(network, new Account(payer.accountId(), sequence), op)

      // Delivered already, by Veil or anyone else: the nonce is spent. Mainnet asked
      // before, but a delivery just ahead in the queue may have spent it since.
      const used = await whenFree(() => server.simulateTransaction(build(isNonceUsed())))
      if (saysUsed(used)) return alreadyDelivered()
      if (expired(used.latestLedger)) {
        if (network === 'mainnet') return await attestAgain(nonce)
        return json({ error: 'This transfer waited too long to be delivered, so Circle must attest it again.' }, 422)
      }
      // Or failed just ahead in the queue.
      const failed = network === 'mainnet' ? failedBefore(nonce) : null
      if (failed) return failed

      const tx = build(
        new Contract(circle.forwarder).call(
          'mint_and_forward',
          xdr.ScVal.scvBytes(Buffer.from(message)),
          xdr.ScVal.scvBytes(Buffer.from(attestation)),
        ),
      )
      const sim = await whenFree(() => server.simulateTransaction(tx, undefined, 'enforce'))
      if (rpc.Api.isSimulationError(sim)) {
        return (await accountRefusal()) ?? json({ error: `The network refused the delivery: ${short(sim.error)}` }, 422)
      }
      const prepared = assembleCall(tx, sim)
      if (mostItCosts(prepared) > MAX_FEE_STROOPS[network]) {
        return json({ error: 'This delivery would cost more than Veil pays for one.' }, 422)
      }
      if (!limit.deliveriesByCaller.take(caller)) return json({ error: 'Too many deliveries from here. Try again within the hour.' }, 429)
      if (!limit.allDeliveries.take('all')) {
        limit.deliveriesByCaller.give(caller)
        return json({ error: 'Veil has delivered as many as it will this hour. Try again later.' }, 429)
      }

      if (network === 'testnet') await refillWhenLow(server, key.publicKey())
      const sent = await server.sendTransaction(signCall(prepared, key))
      if (sent.status !== 'PENDING') {
        if (network === 'mainnet' || notItsTurn(sent)) {
          limit.deliveriesByCaller.give(caller)
          limit.allDeliveries.give('all')
          return network === 'mainnet' ? notTaken(sent, key.publicKey()) : busy()
        }
        return json({ error: `The network did not accept the delivery (${sent.status}).` }, 502)
      }
      const done = await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 })
      if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
        // Failed on chain: Veil paid for it, so mainnet does not try it again soon,
        // unless it was delivered meanwhile, or it expired on the way.
        if (network === 'mainnet' && done.status === rpc.Api.GetTransactionStatus.FAILED) {
          const after = await whenFree(() => server.simulateTransaction(build(isNonceUsed()))).catch(() => null)
          if (after && saysUsed(after)) return alreadyDelivered()
          if (after && expired(after.latestLedger)) return await attestAgain(nonce)
          // It counts as a failure whatever the reason, which the account may be.
          const failure = deliveryFailed(nonce, sent.hash, done.status)
          return (await accountRefusal()) ?? failure
        }
        // Not seen in time: when another server used its number it never will be, so testnet's page asks again.
        // A transfer is delivered once, and one that went through after all is answered as delivered.
        if (network === 'testnet' && done.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return busy()
        return json({ error: `The delivery did not succeed (${done.status}).`, hash: sent.hash }, 502)
      }
      const feeXlm = Number(done.resultXdr.feeCharged().toString()) / 10_000_000
      return json({ status: 'delivered', hash: sent.hash, recipient, amount, feeXlm, android })
    })
  } catch (error: unknown) {
    return unreachable(network, error)
  }
}
