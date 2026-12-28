/**
 * How every contract call Veil sends gets its fee: the SDK, the web wallet and
 * its server, on both networks. Mainnet keeps exactly what the Stellar SDK
 * does. Testnet's fees need more, because storage there can cost thousands of
 * times what it does on mainnet: above its target size a network's rent climbs
 * steeply (CAP-66), and testnet went above it in December 2026. The XLM there
 * comes from Friendbot and is worth nothing, so a high fee is paid rather than
 * refused. On mainnet a fee like these is a mistake.
 *
 * Two things a dear fee needs that the Stellar SDK does not do:
 *
 *   - Room. Rent moves between the simulation and the ledger the transaction
 *     lands in, and the transaction then fails with
 *     INSUFFICIENT_REFUNDABLE_FEE. What is not used is given back in the same
 *     transaction, but the account must hold it when the transaction is sent.
 *   - A fee above 429.4967295 XLM, the most a transaction's own fee field
 *     holds (32 bits). A fee bump's field has 64, so the signer bumps its own
 *     transaction.
 */
import {
  BASE_FEE,
  Networks,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
  type FeeBumpTransaction,
  type Keypair,
} from '@stellar/stellar-sdk'

const XLM = 10_000_000
/** The most a transaction's own fee field holds, in stroops. */
const MOST_OWN_FEE = 0xffff_ffff

/**
 * The room a testnet call gets above what its simulation asked: 10 XLM, and a
 * tenth of what was asked. Two things rise while a call waits, and one part is
 * for each.
 *
 * The 10 XLM is for storage a call pays for that its simulation did not see:
 * each ledger that passes is one more to pay for when it renews an entry. That
 * has nothing to do with what the call asked: on 22 December 2026 one that
 * asked 0.0006 XLM needed 0.0122 seconds later, and closing a perps position
 * asked 0.016 more with each ledger. The longest a call here is valid is 180
 * seconds, about 36 ledgers: 0.6 XLM that day, and 6 at ten times its rent. A
 * share of what such a call asked would cover none of it.
 *
 * The tenth is for the price itself, which every stored byte pays, so it is a
 * share. It moves once in 64 ledgers, and rose about 1.2% each time that day.
 * The simulation's own margin, 15% that day, is on top of that, but none of it
 * is promised.
 *
 * As much again as was asked, which one of Veil's two earlier rules gave,
 * would not hold at ten times the rent: a call that asks 1,500 XLM would need
 * 3,000 in the account, of the 10,000 Friendbot gives, and is above the 2,000
 * Veil's own fee payer offers for one.
 */
export const roomFor = (asked: number): number => 10 * XLM + Math.ceil(asked / 10)

export const isTestnet = (networkPassphrase: string): boolean => networkPassphrase === Networks.TESTNET

/** Whether the fee a simulation asks for fits in a transaction's own fee field. */
export const feeFits = (sim: rpc.Api.SimulateTransactionSuccessResponse): boolean =>
  !(Number(sim.minResourceFee) + Number(BASE_FEE) > MOST_OWN_FEE)

const resourceFeeOf = (tx: Transaction): number => {
  const ext = tx.toEnvelope().v1().tx().ext()
  return ext.switch() === 1 ? Number(ext.sorobanData().resourceFee().toString()) : 0
}

/** The most `tx` can cost, in stroops, with the fee bump signCall puts around it when it needs one. */
export function mostItCosts(tx: Transaction): number {
  const resourceFee = resourceFeeOf(tx)
  const own = Number(tx.fee)
  return own >= resourceFee + Number(BASE_FEE) ? own : resourceFee + 2 * Number(BASE_FEE)
}

/** `raw` with what its simulation found: the Stellar SDK's assembleTransaction, and on testnet with room. */
export function assembleCall(
  raw: Transaction | FeeBumpTransaction,
  sim: rpc.Api.SimulateTransactionSuccessResponse,
): Transaction {
  if (!isTestnet(raw.networkPassphrase)) return rpc.assembleTransaction(raw, sim).build()
  const call = 'innerTransaction' in raw ? raw.innerTransaction : raw
  const found = sim.transactionData.build()
  const asked = Number(found.resourceFee().toString())
  const resourceFee = asked + roomFor(asked)
  // Assembled without the resource fee, which may not fit, and given it below.
  const withoutFee = { ...sim, transactionData: new SorobanDataBuilder(found).setResourceFee(0) }
  const envelope = rpc.assembleTransaction(call, withoutFee).build().toEnvelope()
  const tx = envelope.v1().tx()
  const bid = Number(call.fee) - resourceFeeOf(call)
  tx.fee(Math.min(Math.max(bid, Number(BASE_FEE)) + resourceFee, MOST_OWN_FEE))
  tx.ext(new xdr.TransactionExt(1, new SorobanDataBuilder(found).setResourceFee(resourceFee).build()))
  return new Transaction(envelope, call.networkPassphrase)
}

/** `raw` simulated and assembled: the Stellar SDK's server.prepareTransaction, by the rule above. */
export async function prepareCall(server: Pick<rpc.Server, 'simulateTransaction'>, raw: Transaction): Promise<Transaction> {
  const sim = await server.simulateTransaction(raw)
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error)
  return assembleCall(raw, sim)
}

/**
 * The unsigned fee bump that a signed testnet call goes out in when its fee
 * does not fit in it, paid by `payer`. Null when it fits, and always on mainnet.
 */
export function ownFeeBump(tx: Transaction, payer: string): FeeBumpTransaction | null {
  if (!isTestnet(tx.networkPassphrase) || mostItCosts(tx) === Number(tx.fee)) return null
  return TransactionBuilder.buildFeeBumpTransaction(payer, BASE_FEE, tx, tx.networkPassphrase)
}

/** `tx` signed by `key`, its source, ready to send: as it is, or inside a fee bump of its own. */
export function signCall(tx: Transaction, key: Keypair): Transaction | FeeBumpTransaction {
  tx.sign(key)
  const bump = ownFeeBump(tx, key.publicKey())
  bump?.sign(key)
  return bump ?? tx
}

/**
 * What to say when a node refused a testnet call because its account cannot
 * pay the fee: how much it would need. Null for anything else, and on mainnet.
 */
export function tooDearMessage(sent: { errorResult?: unknown }, tx: Transaction | FeeBumpTransaction): string | null {
  if (!isTestnet(tx.networkPassphrase)) return null
  const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx
  if (!inner.operations.some(({ type }) => type === 'invokeHostFunction')) return null
  try {
    const result = sent.errorResult as { result(): { switch(): { name: string } } }
    if (result.result().switch().name !== 'txInsufficientBalance') return null
  } catch {
    return null
  }
  const needed = Math.ceil(Number(tx.fee) / XLM).toLocaleString('en-US')
  return (
    'Stellar’s test network is too busy for this just now: storing data on it costs far more than usual. ' +
    `Your account needs ${needed} test XLM free for the fee, and has less. Nothing was sent, and nothing moved. Try again later.`
  )
}
