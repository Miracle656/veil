/**
 * A payment to a deposit address (W…), made and sent: by Send (payDepositAddress)
 * and by a pay page's test account (lib/payWithTestMoney.ts).
 *
 * The Stellar SDK (14.x) cannot build, read or sign a transaction that holds a W
 * address (CAP-84). So the payment is built and simulated to the plain contract,
 * which takes the same balance, and then the W address is written over the
 * contract's in the finished bytes. From there on the bytes are handled here and
 * never given back to the SDK. The number in a W address is what says who paid,
 * so a payment that would leave without it is not signed.
 *
 * Testnet only, whatever lib/depositsOpen.ts says: what is signed here is signed
 * over testnet's passphrase and could not count on mainnet. Its fees and its room
 * were tried on testnet alone.
 */
import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  hash as sha256,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { decodeMuxedContract } from '@veil/muxed-contract'
import { assembleCall, mostItCosts } from '@veil/testnet-fees'

import { depositAssets, depositsAreOpen, type DepositAsset } from './depositAddresses'
import { ONE_IN_DOUBT, inDoubt, rememberPaid, settlePaid } from './depositsPaid'
import { DEPOSITS_CLOSED } from './depositToPay'
import { EMPTY_TEST_WALLET_MESSAGE } from './horizonError'
import { NETWORKS, type VeilNetworkName } from './network'
import { ask, wait } from './rpcAsk'
import { failedOnLedger, notSent, refused } from './txFailed'
import { TX_VALID_SECONDS } from './txValidity'
import { SEQUENCE_USED_POLLS, UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from './txUnconfirmed'
import { formatUnits } from './yield/units'

const TESTNET = NETWORKS.testnet
export const LOOK_AGAIN_MS = 1_000
/**
 * The bid for a place in a ledger, in stroops: 0.1 test XLM at most, and what the
 * others in the ledger make it cost. At the smallest bid, 100, a payment of ours was
 * taken on 23 December 2026 and never reached a ledger before its time was over: half
 * of the calls on testnet bid 200 or more then, and one in ten 100,000.
 */
const BID = '1000000'
/** The most a token's balance, and so one payment, can be. */
const MOST = 2n ** 63n - 1n

export interface Money {
  asset: DepositAsset
  /** In smallest units (7 decimals). */
  amount: bigint
}

/** A payment that is ready to send. The Stellar SDK cannot read its envelope. */
export interface Signed {
  hash: string
  /** In base64. */
  envelope: string
}

export function stopWhenTold(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Stopped.', 'AbortError')
}

// ── The bytes ──────────────────────────────────────────────────────────────

/** ScVal's tag for an address (SCV_ADDRESS), then ScAddress's for a contract, and for a muxed contract (CAP-84). */
const ADDRESS_TAG = [0, 0, 0, 18]
const CONTRACT_TAG = [0, 0, 0, 1]
const MUXED_CONTRACT_TAG = [0, 0, 0, 5]
/** EnvelopeType's ENVELOPE_TYPE_TX, which stands before a transaction in what is signed and in what is sent. */
const TRANSACTION_TAG = [0, 0, 0, 2]

const joined = (...parts: ArrayLike<number>[]): Uint8Array => {
  const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  return bytes
}

/**
 * The bytes of `tx`, a SAC transfer to the plain contract of `address`, with
 * `address` in the contract's place in the call's arguments and in the payer's
 * authorization of it. The footprint keeps the contract: its balance is what the
 * token writes. Throws unless exactly those two were found.
 */
export function withMuxedRecipient(tx: Transaction, address: string): Uint8Array {
  const muxed = decodeMuxedContract(address)
  if (!muxed) throw new Error('Not a muxed contract address.')
  const contractId = new Contract(muxed.contract).address().toBuffer()
  const plain = joined(ADDRESS_TAG, CONTRACT_TAG, contractId)
  const id = new Uint8Array(8)
  new DataView(id.buffer).setBigUint64(0, muxed.id)
  // MuxedContract { uint64 id; ContractID contractId; }: the number comes first.
  const withId = joined(ADDRESS_TAG, MUXED_CONTRACT_TAG, id, contractId)

  const inner = tx.toEnvelope().v1().tx()
  const whole = new Uint8Array(inner.toXDR())
  // The footprint is in the last part of a transaction, so only what is before that is looked through.
  const end = whole.length - inner.ext().toXDR().length
  const parts: ArrayLike<number>[] = []
  let from = 0
  // Everything in XDR starts at a multiple of 4.
  for (let at = 0; at + plain.length <= end; at += 4) {
    if (!plain.every((byte, i) => whole[at + i] === byte)) continue
    parts.push(whole.subarray(from, at), withId)
    from = at + plain.length
    at = from - 4
  }
  if (parts.length !== 4) throw new Error('This transaction does not pay that address once.')
  return joined(...parts, whole.subarray(from))
}

/** A transaction's hash on testnet, and its envelope with `key`'s signature, ready to send. */
export function signedForTestnet(txBytes: Uint8Array, key: Keypair): Signed {
  const network = sha256(Buffer.from(Networks.TESTNET))
  const hash = sha256(Buffer.from(joined(network, TRANSACTION_TAG, txBytes)))
  const signatures = joined([0, 0, 0, 1], key.signatureHint(), [0, 0, 0, 64], key.sign(hash))
  return { hash: hash.toString('hex'), envelope: Buffer.from(joined(TRANSACTION_TAG, txBytes, signatures)).toString('base64') }
}

/**
 * `tx` with more room than its simulation asked for: the event is a little
 * larger with a number in it, and what the ledger holds can change on the way.
 * assembleCall's fee covers it, and what is not used is not paid.
 */
function withRoom(tx: Transaction): Transaction {
  const envelope = tx.toEnvelope()
  const inner = envelope.v1().tx()
  const data = new SorobanDataBuilder(inner.ext().sorobanData())
  const resources = inner.ext().sorobanData().resources()
  const more = (n: number) => Math.ceil(n * 1.25) + 500
  data.setResources(more(resources.instructions()), more(resources.diskReadBytes()), more(resources.writeBytes()))
  inner.ext(new xdr.TransactionExt(1, data.build()))
  return new Transaction(envelope, tx.networkPassphrase)
}

// ── The payment ────────────────────────────────────────────────────────────

/** The payment as the Stellar SDK can hold it, to simulate: to the plain contract in `address`. */
export function plainPayment(account: Account, address: string, { asset, amount }: Money): Transaction {
  const muxed = decodeMuxedContract(address)
  const token = depositAssets('testnet').find((one) => one.code === asset)?.contract
  // Number 0 is never given out, and no list has it.
  if (!muxed || muxed.id === 0n) throw new Error('This address is not right. Nothing was paid.')
  if (!token) throw new Error('A deposit address cannot be paid in this asset. Nothing was paid.')
  if (amount <= 0n || amount > MOST) throw new Error('This amount cannot be paid. Nothing was paid.')
  return new TransactionBuilder(account, { fee: BID, networkPassphrase: Networks.TESTNET })
    .addOperation(
      new Contract(token).call(
        'transfer',
        new Address(account.accountId()).toScVal(),
        new Address(muxed.contract).toScVal(),
        nativeToScVal(amount, { type: 'i128' }),
      ),
    )
    .setTimeout(TX_VALID_SECONDS)
    .build()
}

/** `raw`, from plainPayment, as its simulation found it, paying `address` itself, and signed. `plain` is the same to the plain contract, for the SDK to read. */
export function signPayment(raw: Transaction, sim: rpc.Api.SimulateTransactionSuccessResponse, address: string, key: Keypair): Signed & { plain: Transaction } {
  const tx = assembleCall(raw, sim)
  // A fee above what its own field holds takes a fee bump, which the SDK would have to read this transaction for.
  if (mostItCosts(tx) !== Number(tx.fee)) throw new Error('Stellar’s test network is too busy for this just now. Nothing was paid. Try again later.')
  return { ...signedForTestnet(withMuxedRecipient(withRoom(tx), address), key), plain: tx }
}

// ── Talking to testnet ─────────────────────────────────────────────────────

export const question = (method: string, params: object, signal?: AbortSignal) => ask(TESTNET.rpcUrl, method, params, signal)

async function entryOf(key: Keypair, signal?: AbortSignal): Promise<xdr.AccountEntry | null> {
  const ledgerKey = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: key.xdrPublicKey() }))
  const { entries } = (await question('getLedgerEntries', { keys: [ledgerKey.toXDR('base64')] }, signal)) as { entries?: { xdr: string }[] }
  return entries?.length ? xdr.LedgerEntryData.fromXDR(entries[0].xdr, 'base64').account() : null
}

/** The account as the RPC knows it, or null while it does not. */
export async function accountOf(key: Keypair, signal?: AbortSignal): Promise<Account | null> {
  const entry = await entryOf(key, signal)
  return entry && new Account(key.publicKey(), entry.seqNum().toString())
}

/** The XLM an account can let go of, in stroops: all but its reserve and what its offers hold. */
export function freeXlm(entry: xdr.AccountEntry): bigint {
  const first = entry.ext().switch() === 1 ? entry.ext().v1() : null
  const second = first?.ext().switch() === 2 ? first.ext().v2() : null
  const selling = first ? BigInt(first.liabilities().selling().toString()) : 0n
  const reserves = 2 + entry.numSubEntries() + (second ? second.numSponsoring() - second.numSponsored() : 0)
  return BigInt(entry.balance().toString()) - selling - BigInt(reserves) * 5_000_000n
}

/** What the network said when it did not take a payment: its result, in base64, when it gave one. No W address is in either. */
export interface NotTaken {
  /** From the node it was sent to, which did not pass it on. */
  onSending?: string
  /** From the ledger it failed in. */
  onLedger?: string
  /** No ledger had it, and by the network's own clock its time is over: it can no longer go through. */
  tooLate?: true
}

/** Sends a signed transaction and waits until it is in a ledger. `why` makes the error to throw when it is known not to have gone through. */
export async function sendSigned({ hash, envelope }: Signed, why: (said: NotTaken) => Error, signal?: AbortSignal): Promise<void> {
  stopWhenTold(signal)
  const until = Math.floor(Date.now() / 1000) + TX_VALID_SECONDS
  let left = Infinity
  let onSending: string | undefined
  const notKnown = () => new UnconfirmedTransactionError(UNCONFIRMED_MESSAGE, hash, until)
  // From here on it may go through whatever is heard, so `signal` stops the waiting alone.
  for (let tries = 1; ; tries++) {
    let answer: { status?: unknown; errorResultXdr?: string }
    try {
      // Sent twice, it still counts once: it has one hash.
      answer = (await question('sendTransaction', { transaction: envelope }, signal)) as typeof answer
    } catch {
      if (signal?.aborted) throw notKnown()
      // The answer got lost, and the payment perhaps did not: it is looked up until its time is over.
      break
    }
    if (answer.status === 'PENDING' || answer.status === 'DUPLICATE') break
    if (answer.status === 'TRY_AGAIN_LATER' && tries < 5) {
      await wait(LOOK_AGAIN_MS, signal)
      continue
    }
    // An answer that got lost on the way is asked for again, and then the first
    // try may be what used the account's number. So its hash is looked up.
    onSending = answer.errorResultXdr
    left = SEQUENCE_USED_POLLS
    break
  }
  // Some seconds more, for the ledger that closes after its time.
  while (Date.now() / 1000 < until + 15) {
    await wait(LOOK_AGAIN_MS, signal)
    stopWhenTold(signal)
    // Only the status and the result are read: the envelope in the answer holds the W address.
    const answer = (await question('getTransaction', { hash }, signal).catch(() => null)) as
      { status?: unknown; resultXdr?: string; latestLedgerCloseTime?: unknown } | null
    if (answer?.status === 'SUCCESS') return
    if (answer?.status === 'FAILED') throw why({ onLedger: answer.resultXdr ?? '' })
    if (answer?.status === 'NOT_FOUND' && Number(answer.latestLedgerCloseTime) > until) throw why({ tooLate: true })
    if (--left <= 0) throw why({ onSending })
  }
  throw notKnown()
}

// ── Send's payment ─────────────────────────────────────────────────────────

const resultIn = (result: string | undefined): xdr.TransactionResult | undefined => {
  try {
    return result ? xdr.TransactionResult.fromXDR(result, 'base64') : undefined
  } catch {
    return undefined
  }
}

/** The token's own codes for a balance that is too small, or that is not there. */
const NOT_ENOUGH = /Error\(Contract, #1[03]\)/

export interface DepositPayment extends Money {
  /** The network the wallet is on. */
  network: VeilNetworkName
  /** The address to pay, W…. */
  address: string
  /** The account that pays, and signs. The passkey was asked for before this. */
  key: Keypair
  /** Told the hash just before it is sent: from then on it may go through. */
  onSending: (hash: string) => void
}

/**
 * Pays a deposit address from the spending account, once. Resolves with the hash
 * when it is in a ledger. Throws an UnconfirmedTransactionError when it may still
 * go through, and otherwise what a person can read, when nothing was paid.
 */
export async function payDepositAddress({ network, address, key, asset, amount, onSending }: DepositPayment): Promise<string> {
  if (network !== 'testnet' || !depositsAreOpen(network) || TESTNET.networkPassphrase !== Networks.TESTNET) throw new Error(DEPOSITS_CLOSED)

  // And the RPC itself says so: its address can be set to another one when the site is built.
  const [{ passphrase }, entry] = await Promise.all([question('getNetwork', {}) as Promise<{ passphrase?: unknown }>, entryOf(key)]).catch(() => {
    throw new Error('The test network did not answer. Nothing was paid. Try again in a moment.')
  })
  if (passphrase !== Networks.TESTNET) throw new Error(DEPOSITS_CLOSED)
  if (!entry) throw new Error(EMPTY_TEST_WALLET_MESSAGE)

  const raw = plainPayment(new Account(key.publicKey(), entry.seqNum().toString()), address, { asset, amount })
  const sim = rpc.parseRawSimulation(
    (await question('simulateTransaction', { transaction: raw.toXDR() }).catch(() => {
      throw new Error('The test network did not answer. Nothing was paid. Try again in a moment.')
    })) as rpc.Api.RawSimulateTransactionResponse,
  )
  if (!rpc.Api.isSimulationSuccess(sim)) {
    const said = rpc.Api.isSimulationError(sim) ? sim.error : 'no result'
    throw NOT_ENOUGH.test(said) ? new Error(`Your spending account does not have that much ${asset} to send. Nothing was paid.`) : notSent(said)
  }
  const signed = signPayment(raw, sim, address, key)
  // The whole fee must be in the account as the payment is made, though most of it comes back.
  // Without it the payment fails in a ledger, each time it is tried, and costs a fee each time.
  const fee = BigInt(signed.plain.fee)
  const most = freeXlm(entry) - fee
  if (most < (asset === 'XLM' ? amount : 0n)) {
    const needs = `about ${(fee + 9_999_999n) / 10_000_000n} XLM free for its fee, and what is not used comes back`
    throw new Error(
      asset === 'XLM' && most > 0n
        ? `This payment needs ${needs}. So you can send ${formatUnits(most)} XLM at most. Nothing was paid.`
        : `This payment needs ${needs}. Your spending account has less XLM than that. Nothing was paid.`,
    )
  }
  // The last thing before it goes: another tab may have sent one since this one was opened.
  if (inDoubt(address, network)) throw new Error(ONE_IN_DOUBT)
  rememberPaid({ network, address, asset, amount, hash: signed.hash, until: Number(signed.plain.timeBounds!.maxTime) })
  onSending(signed.hash)
  await sendSigned(signed, ({ onLedger, onSending: atOnce, tooLate }) => {
    if (tooLate) return new Error('The test network did not take this payment in time, and it can no longer go through. Nothing was paid. Try again.')
    if (onLedger !== undefined) return failedOnLedger({ resultXdr: resultIn(onLedger) }, 'FAILED')
    const errorResult = resultIn(atOnce)
    // Only a reason says that it is not there. One whose number is used may be the payment that used it, and is not known either.
    return errorResult ? refused({ hash: signed.hash, errorResult }, signed.plain) : new UnconfirmedTransactionError(UNCONFIRMED_MESSAGE, signed.hash, null)
  }).catch((error) => {
    if (!(error instanceof UnconfirmedTransactionError)) settlePaid(signed.hash, 'gone')
    throw error
  })
  settlePaid(signed.hash, 'landed')
  return signed.hash
}
