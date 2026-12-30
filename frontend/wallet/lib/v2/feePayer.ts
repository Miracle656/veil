/**
 * Veil's fee payer for v2 wallets on testnet: what the fee relay
 * (app/api/v2/relay) and Veil's x402 facilitator (lib/x402Facilitator.ts)
 * share. Server only: it reads V2_RELAYER_SECRET_KEY.
 *
 * Both send transactions from the same account, so they share one queue (each
 * transaction takes the account's next sequence number) and one daily budget.
 * Each decides for itself what it pays for: the relay with planRelay, the
 * facilitator with the x402 checks and then planRelay too.
 *
 * The fee payer signs nothing but the fee. The simulation runs in enforce
 * mode, so a call that needs a signature it was not given fails instead of
 * having one recorded for it.
 */
import { Address, BASE_FEE, Keypair, Networks, Operation, Transaction, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk'

import { assembleCall, mostItCosts, signCall } from '@veil/testnet-fees'
import { MAX_TESTNET_FEE_STROOPS, notItsTurn, refillWhenLow } from '../testnetPayer'
import { V2_TESTNET } from './config'
import { createWindowLimiter, testnetTokens, type RelayScope } from './relayPolicy'
import { whenFree } from '../rpcAsk'

export const STROOPS_PER_XLM = 10_000_000
/**
 * The most the fee payer pays for one call, whatever the call is. Which call
 * costs most depends on what it stores, and on testnet's price for storage that
 * day: on 22 December 2026 a wallet cost up to 28 XLM to create, and an
 * agent's first payment from it up to 98.
 */
export const MAX_FEE_STROOPS = MAX_TESTNET_FEE_STROOPS
/**
 * The most this server instance spends in a day, on everyone's calls together:
 * ten fillings from Friendbot. A visit that tries everything costs about 300
 * XLM at the prices of 22 December 2026, and 3,000 at ten times those.
 */
const DAILY_BUDGET_STROOPS = 100_000 * STROOPS_PER_XLM
/** Of that, one caller's share, so nobody spends the day's budget for everyone else. */
const CALLER_BUDGET_STROOPS = DAILY_BUDGET_STROOPS / 4
const DAY_MS = 24 * 3_600_000

const budget = createWindowLimiter(DAILY_BUDGET_STROOPS, DAY_MS)
const budgetByCaller = createWindowLimiter(CALLER_BUDGET_STROOPS, DAY_MS)

// Testnet only, like the v2 wallet itself. Not read from lib/network, which
// loads the client SDK.
export const testnet = {
  networkPassphrase: Networks.TESTNET,
  rpcUrl: process.env.V2_RELAYER_RPC_URL?.trim() || 'https://soroban-testnet.stellar.org',
}

/** What the fee payer pays for: Veil's v2 contracts and testnet's XLM, USDC and EURC. */
export const scope: RelayScope = {
  factory: V2_TESTNET.factory,
  tokens: testnetTokens(testnet.networkPassphrase),
  recipientList: V2_TESTNET.recipientAllowlistPolicy,
}

/** Every contract a call Veil pays for may run, besides the wallets that sign it and the one it creates. */
const VEILS_OWN: readonly string[] = [
  ...scope.tokens,
  V2_TESTNET.factory,
  V2_TESTNET.webauthnVerifier,
  V2_TESTNET.ed25519Verifier,
  V2_TESTNET.mldsaVerifier,
  V2_TESTNET.spendingLimitPolicy,
  V2_TESTNET.recipientAllowlistPolicy,
]

export function relayerKey(): Keypair | null {
  const secret = process.env.V2_RELAYER_SECRET_KEY?.trim()
  if (!secret) return null
  try {
    return Keypair.fromSecret(secret)
  } catch {
    return null
  }
}

/** Calls go one at a time, so an RPC that never answers one would hold up everybody's. */
const RPC_TIMEOUT_MS = 15_000
/** How long the network may take one after it is made. */
const VALID_SECONDS = 60

/** Testnet's RPC, with a time limit on every question. The SDK has no option for it, so it goes on its HTTP client. */
export function testnetServer(): rpc.Server {
  const server = new rpc.Server(testnet.rpcUrl, { allowHttp: testnet.rpcUrl.startsWith('http://') })
  const { httpClient } = server as unknown as { httpClient: { defaults: { timeout?: number } } }
  httpClient.defaults.timeout = RPC_TIMEOUT_MS
  return server
}

export const xlm = (stroops: number) => stroops / STROOPS_PER_XLM

export const short = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text)

/** True when `address` is a contract running the v2 wallet's Wasm. */
export async function isVeilWallet(server: rpc.Server, address: string): Promise<boolean> {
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
export function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  return next
}

export type WalletCall = { func: xdr.HostFunction; auth: xdr.SorobanAuthorizationEntry[] }

export type Prepared =
  | { ok: true; prepared: Transaction; sim: rpc.Api.SimulateTransactionSuccessResponse; fee: number }
  /** It would run a contract that is not Veil's. */
  | { ok: false; outside: string }
  | { ok: false; outside?: undefined; sim: rpc.Api.SimulateTransactionErrorResponse }

/**
 * A contract the simulated call touches that is not Veil's, or null. The call
 * alone does not show it: a wallet's policies and signature verifiers are
 * contracts anybody can write, and the wallet runs them. Whatever runs or
 * stores anything has its contract in the footprint.
 */
function outsideContract(call: WalletCall, sim: rpc.Api.SimulateTransactionSuccessResponse): string | null {
  const known = new Set(VEILS_OWN)
  for (const entry of call.auth) known.add(Address.fromScAddress(entry.credentials().address().address()).toString())
  const called = call.func.invokeContract()
  const created = sim.result?.retval
  if (
    Address.fromScAddress(called.contractAddress()).toString() === scope.factory &&
    created?.switch().value === xdr.ScValType.scvAddress().value
  ) {
    known.add(Address.fromScVal(created).toString())
  }
  const footprint = sim.transactionData.build().resources().footprint()
  for (const key of [...footprint.readOnly(), ...footprint.readWrite()]) {
    if (key.switch().value !== xdr.LedgerEntryType.contractData().value) continue
    const contract = Address.fromScAddress(key.contractData().contract()).toString()
    if (!known.has(contract)) return contract
  }
  return null
}

/**
 * The call as a transaction from the fee payer, simulated in enforce mode and
 * assembled. Nothing is signed or sent. A call that would run a contract that
 * is not Veil's is not prepared. Its authorizations must have passed planRelay
 * or the x402 checks: each an address's own. To send it afterwards, call this
 * inside oneAtATime, so the sequence number is still the next one.
 */
export async function prepareAsFeePayer(server: rpc.Server, key: Keypair, call: WalletCall): Promise<Prepared> {
  const source = await server.getAccount(key.publicKey())
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: testnet.networkPassphrase })
    .addOperation(Operation.invokeHostFunction({ func: call.func, auth: call.auth }))
    .setTimeout(VALID_SECONDS)
    .build()
  const sim = await whenFree(() => server.simulateTransaction(tx, undefined, 'enforce'))
  if (rpc.Api.isSimulationError(sim)) return { ok: false, sim }
  const outside = outsideContract(call, sim)
  if (outside) return { ok: false, outside }
  const prepared = assembleCall(tx, sim)
  return { ok: true, prepared, sim, fee: mostItCosts(prepared) }
}

/** The authorizations a prepared transaction will carry: what was signed must still be only these. */
export const authOf = (prepared: Transaction) => (prepared.operations[0] as Operation.InvokeHostFunction).auth ?? []

export type Sent =
  | { ok: true; hash: string; feeStroops: number; returnValue: xdr.ScVal | null }
  | { ok: false; status: 429 | 502 | 503; error: string; hash?: string }

/** Said when it was sent and nobody knows how it ended. It may still go through. */
const LOST = 'The network has not said whether this went through, and it still may. Look at the wallet before trying again.'

/** How often, and how far apart, one is sent when it is not its turn. A ledger closes about every five seconds. */
const TURNS = 6
const TURN_MS = 3_000

/** Looks for a sent transaction this often, a second apart, in rounds: 30 seconds in all. */
const ROUNDS = 10
const LOOKS = 3

/**
 * How the transaction `hash` ended. 'number-used' when another of the account's
 * transactions went through with its number, so this one never can: two nodes
 * each took one, and the network keeps one. NOT_FOUND when nobody knows.
 */
async function howItEnded(server: rpc.Server, payer: string, number: string, hash: string): Promise<rpc.Api.GetTransactionResponse | 'number-used'> {
  const account = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(payer).xdrAccountId() }))
  /** The ledger in which its number was seen used, by it or by another. A node that has not come that far may just not know of it. */
  let usedBy = Infinity
  for (let round = 1; ; round++) {
    const looked = await server.pollTransaction(hash, { attempts: LOOKS, sleepStrategy: () => 1000 })
    if (looked.status !== rpc.Api.GetTransactionStatus.NOT_FOUND || round === ROUNDS) return looked
    if (looked.latestLedger >= usedBy) return 'number-used'
    const { entries, latestLedger } = await server.getLedgerEntries(account)
    const last = entries[0]?.val.account().seqNum().toString()
    if (last && BigInt(last) >= BigInt(number)) usedBy = Math.min(usedBy, latestLedger)
  }
}

/** `prepared`, unsigned, with the number after `account`'s and as much time as it had. What it does and may cost stay the same. */
function withNextNumber(prepared: Transaction, account: { sequenceNumber(): string }): Transaction {
  const envelope = prepared.toEnvelope()
  const tx = envelope.v1().tx()
  tx.seqNum(xdr.Int64.fromString((BigInt(account.sequenceNumber()) + 1n).toString()))
  tx.cond().timeBounds().maxTime(xdr.Uint64.fromString(String(Math.floor(Date.now() / 1000) + VALID_SECONDS)))
  envelope.v1().signatures([])
  return new Transaction(envelope, prepared.networkPassphrase)
}

/**
 * Sign the fee and send, inside today's budget and `caller`'s share of it. Call
 * inside oneAtATime, after prepareAsFeePayer. Waits for its turn when another
 * server is sending from the account, and for the result.
 */
export async function sendAsFeePayer(server: rpc.Server, key: Keypair, prepared: Transaction, fee: number, caller: string): Promise<Sent> {
  if (!budgetByCaller.take(caller, fee)) {
    return { ok: false, status: 429, error: "Veil's fee payer has paid as much from here as it will today. Try again tomorrow." }
  }
  if (!budget.take('all', fee)) {
    budgetByCaller.give(caller, fee)
    return { ok: false, status: 429, error: "Veil's fee payer has spent today's budget. Try again tomorrow." }
  }
  const giveBack = (stroops: number) => {
    budget.give('all', stroops)
    budgetByCaller.give(caller, stroops)
  }
  await refillWhenLow(server, key.publicKey())
  const ask = <T>(question: Promise<T>): Promise<T | null> =>
    question.catch((error: unknown) => {
      console.error('[v2 fee payer]', error instanceof Error ? error.message : error)
      return null
    })

  /** Sends it once and waits for how it ended. Null when it was not its turn: it did not go through, and never will. */
  const sendOnce = async (call: Transaction): Promise<Sent | null> => {
    const signed = signCall(call, key)
    // Known before it is sent, so an answer that never comes still names it. What may have been spent stays counted.
    const lost: Sent = { ok: false, status: 502, error: LOST, hash: signed.hash().toString('hex') }
    const submitted = await ask(server.sendTransaction(signed))
    if (!submitted) return lost
    if (notItsTurn(submitted)) return null
    if (submitted.status !== 'PENDING') {
      giveBack(fee)
      if (submitted.errorResult?.result().switch().name === 'txInsufficientBalance') {
        return { ok: false, status: 503, error: "Veil's fee payer is out of test XLM. Try again in a minute." }
      }
      return { ok: false, status: 502, error: `The network did not accept the transaction (${submitted.status}).` }
    }
    const done = await ask(howItEnded(server, key.publicKey(), call.sequence, submitted.hash))
    if (done === 'number-used') return null
    if (!done || done.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return lost
    const charged = Number(done.resultXdr.feeCharged().toString())
    giveBack(Math.max(0, fee - charged))
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      return { ok: false, status: 502, error: `The transaction did not succeed (${done.status}).`, hash: submitted.hash }
    }
    return { ok: true, hash: submitted.hash, feeStroops: charged, returnValue: done.returnValue ?? null }
  }

  let sent = await sendOnce(prepared)
  for (let turn = 1; !sent && turn < TURNS; turn++) {
    await new Promise((resolve) => setTimeout(resolve, TURN_MS))
    const account = await ask(server.getAccount(key.publicKey()))
    if (account) sent = await sendOnce(withNextNumber(prepared, account))
  }
  if (sent) return sent
  giveBack(fee)
  return { ok: false, status: 503, error: 'Many people are trying this just now, and this did not go through. Try again in a few seconds.' }
}
