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
import { Address, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, rpc, xdr, type Transaction } from '@stellar/stellar-sdk'

import { V2_TESTNET } from './config'
import { createWindowLimiter, testnetTokens, type RelayKind, type RelayScope } from './relayPolicy'

export const STROOPS_PER_XLM = 10_000_000
/**
 * The most the fee payer pays for one call. Creating a wallet costs far more
 * than using one: it pays rent on the wallet's keys, the ML-DSA-65 public key
 * alone being 1,952 bytes.
 */
export const MAX_FEE_STROOPS: Record<RelayKind, number> = {
  'create-wallet': 20 * STROOPS_PER_XLM,
  'wallet-call': 2 * STROOPS_PER_XLM,
  send: 2 * STROOPS_PER_XLM,
}
/** The most this server instance spends in a day, on everyone's calls together. */
const DAILY_BUDGET_STROOPS = 1_000 * STROOPS_PER_XLM
const DAY_MS = 24 * 3_600_000

const budget = createWindowLimiter(DAILY_BUDGET_STROOPS, DAY_MS)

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

export function relayerKey(): Keypair | null {
  const secret = process.env.V2_RELAYER_SECRET_KEY?.trim()
  if (!secret) return null
  try {
    return Keypair.fromSecret(secret)
  } catch {
    return null
  }
}

export const testnetServer = () => new rpc.Server(testnet.rpcUrl, { allowHttp: testnet.rpcUrl.startsWith('http://') })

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
  | { ok: false; sim: rpc.Api.SimulateTransactionErrorResponse }

/**
 * The call as a transaction from the fee payer, simulated in enforce mode and
 * assembled. Nothing is signed or sent. To send it afterwards, call this inside
 * oneAtATime, so the sequence number is still the next one.
 */
export async function prepareAsFeePayer(server: rpc.Server, key: Keypair, call: WalletCall): Promise<Prepared> {
  const source = await server.getAccount(key.publicKey())
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: testnet.networkPassphrase })
    .addOperation(Operation.invokeHostFunction({ func: call.func, auth: call.auth }))
    .setTimeout(60)
    .build()
  const sim = await server.simulateTransaction(tx, undefined, 'enforce')
  if (rpc.Api.isSimulationError(sim)) return { ok: false, sim }
  const prepared = rpc.assembleTransaction(tx, sim).build()
  return { ok: true, prepared, sim, fee: Number(prepared.fee) }
}

/** The authorizations a prepared transaction will carry: what was signed must still be only these. */
export const authOf = (prepared: Transaction) => (prepared.operations[0] as Operation.InvokeHostFunction).auth ?? []

export type Sent =
  | { ok: true; hash: string; feeStroops: number; returnValue: xdr.ScVal | null }
  | { ok: false; status: 429 | 502; error: string; hash?: string }

/**
 * Sign the fee and send, inside today's budget. Call inside oneAtATime, after
 * prepareAsFeePayer. Waits for the result.
 */
export async function sendAsFeePayer(server: rpc.Server, key: Keypair, prepared: Transaction, fee: number): Promise<Sent> {
  if (!budget.take('all', fee)) {
    return { ok: false, status: 429, error: "Veil's fee payer has spent today's budget. Try again tomorrow." }
  }
  prepared.sign(key)
  const submitted = await server.sendTransaction(prepared)
  if (submitted.status !== 'PENDING') {
    budget.give('all', fee)
    return { ok: false, status: 502, error: `The network did not accept the transaction (${submitted.status}).` }
  }
  const done = await server.pollTransaction(submitted.hash, { attempts: 30, sleepStrategy: () => 1000 })
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    return { ok: false, status: 502, error: `The transaction did not succeed (${done.status}).`, hash: submitted.hash }
  }
  const charged = Number(done.resultXdr.feeCharged().toString())
  budget.give('all', Math.max(0, fee - charged))
  return { ok: true, hash: submitted.hash, feeStroops: charged, returnValue: done.returnValue ?? null }
}
