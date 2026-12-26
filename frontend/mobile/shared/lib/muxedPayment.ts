// Copied from frontend/wallet/lib/muxedPayment.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { DOMException } from './onPhone'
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
 * A payment is for one network, which is handed in: its RPC, its assets, its fees
 * (lib/depositNetworks.ts) and the passphrase it is signed over all follow from
 * that, and nothing here asks which network the wallet is on. Just before it is
 * signed the finished bytes are read again and compared with what was asked for.
 */
import {
  Account,
  Address,
  Contract,
  Keypair,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  hash as sha256,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { decodeMuxedContract } from '@veil/muxed-contract'
import { assembleCall, mostItCosts } from '@veil/testnet-fees'

import { depositAssets, depositsAreOpen, type DepositAsset } from './depositAddresses'
import { DEPOSIT_NETWORKS, tooMuchAtOnce, type FeeStats } from './depositNetworks'
import { CANNOT_PAY, payeeOn } from './depositPayee'
import { ONE_IN_DOUBT, ONE_MEANWHILE, inDoubt, paidMeanwhile, rememberPaid, settlePaid } from './depositsPaid'
import { contractAddressesWork } from './depositKind'
import { CONTRACT_KIND_CLOSED, DEPOSITS_CLOSED } from './depositToPay'
import { EMPTY_TEST_WALLET_MESSAGE } from './horizonError'
import { NETWORKS, type VeilNetworkName } from './network'
import { ask, wait } from './rpcAsk'
import { failedOnLedger, notSent, refused } from './txFailed'
import { TX_VALID_SECONDS } from './txValidity'
import { SEQUENCE_USED_POLLS, UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from './txUnconfirmed'
import { formatUnits } from './yield/units'

export const LOOK_AGAIN_MS = 1_000
/** The most a token's balance, and so one payment, can be. */
const MOST = 2n ** 63n - 1n

export interface Money {
  asset: DepositAsset
  /** In smallest units (7 decimals). */
  amount: bigint
}

/** A payment that is ready to send. The Stellar SDK cannot read its envelope. */
export interface Signed {
  /** The one network it is signed for, and sent to. */
  network: VeilNetworkName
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

/** `whole` with `other` in the place of each `part` that stands before `end`, and how many there were. */
function swapped(whole: Uint8Array, part: Uint8Array, other: Uint8Array, end = whole.length): { bytes: Uint8Array; times: number } {
  const parts: ArrayLike<number>[] = []
  let from = 0
  let times = 0
  // Everything in XDR starts at a multiple of 4.
  for (let at = 0; at + part.length <= end; at += 4) {
    if (!part.every((byte, i) => whole[at + i] === byte)) continue
    parts.push(whole.subarray(from, at), other)
    times += 1
    from = at + part.length
    at = from - 4
  }
  return { bytes: joined(...parts, whole.subarray(from)), times }
}

/** `address` inside a call, as its number and its contract, and the plain contract alone. */
function inACall(address: string): { withId: Uint8Array; plain: Uint8Array } {
  const muxed = decodeMuxedContract(address)
  if (!muxed) throw new Error('Not a muxed contract address.')
  const contractId = new Contract(muxed.contract).address().toBuffer()
  const id = new Uint8Array(8)
  new DataView(id.buffer).setBigUint64(0, muxed.id)
  // MuxedContract { uint64 id; ContractID contractId; }: the number comes first.
  return { withId: joined(ADDRESS_TAG, MUXED_CONTRACT_TAG, id, contractId), plain: joined(ADDRESS_TAG, CONTRACT_TAG, contractId) }
}

/**
 * The bytes of `tx`, a SAC transfer to the plain contract of `address`, with
 * `address` in the contract's place in the call's arguments and in the payer's
 * authorization of it. The footprint keeps the contract: its balance is what the
 * token writes. Throws unless exactly those two were found.
 */
export function withMuxedRecipient(tx: Transaction, address: string): Uint8Array {
  const { withId, plain } = inACall(address)
  const inner = tx.toEnvelope().v1().tx()
  const whole = new Uint8Array(inner.toXDR())
  // The footprint is in the last part of a transaction, so only what is before that is looked through.
  const { bytes, times } = swapped(whole, plain, withId, whole.length - inner.ext().toXDR().length)
  if (times !== 2) throw new Error('This transaction does not pay that address once.')
  return bytes
}

/** A transaction's hash on `network`, and its envelope with `key`'s signature, ready to send. On another network the signature counts for nothing. */
export function signedFor(network: VeilNetworkName, txBytes: Uint8Array, key: Keypair): Signed {
  const hash = sha256(Buffer.from(joined(sha256(Buffer.from(DEPOSIT_NETWORKS[network].passphrase)), TRANSACTION_TAG, txBytes)))
  const signatures = joined([0, 0, 0, 1], key.signatureHint(), [0, 0, 0, 64], key.sign(hash))
  return { network, hash: hash.toString('hex'), envelope: Buffer.from(joined(TRANSACTION_TAG, txBytes, signatures)).toString('base64') }
}

/**
 * `tx` with more room than its simulation asked for: the event is a little
 * larger with a number in it, and what the ledger holds can change on the way.
 * assembleCall's fee covers it on testnet, and `margin` more does where that adds
 * none. What is not used is not paid.
 */
function withRoom(tx: Transaction, margin: (asked: number) => number): Transaction {
  const envelope = tx.toEnvelope()
  const inner = envelope.v1().tx()
  const data = new SorobanDataBuilder(inner.ext().sorobanData())
  const resources = inner.ext().sorobanData().resources()
  const more = (n: number) => Math.ceil(n * 1.25) + 500
  data.setResources(more(resources.instructions()), more(resources.diskReadBytes()), more(resources.writeBytes()))
  const asked = Number(inner.ext().sorobanData().resourceFee().toString())
  const extra = margin(asked)
  data.setResourceFee(asked + extra)
  inner.fee(inner.fee() + extra)
  inner.ext(new xdr.TransactionExt(1, data.build()))
  return new Transaction(envelope, tx.networkPassphrase)
}

const roomIn = (tx: Transaction, margin: (asked: number) => number): Transaction | null => {
  try {
    return withRoom(tx, margin)
  } catch {
    return null
  }
}

// ── The payment ────────────────────────────────────────────────────────────

const tokenOf = (network: VeilNetworkName, asset: DepositAsset) => depositAssets(network).find((one) => one.code === asset)?.contract

/** The payment as the Stellar SDK can hold it, to simulate: to the plain contract in `address`. */
export function plainPayment(network: VeilNetworkName, account: Account, address: string, { asset, amount }: Money, stats: FeeStats | null = null): Transaction {
  const muxed = decodeMuxedContract(address)
  const token = tokenOf(network, asset)
  // Number 0 is never given out, and no list has it.
  if (!muxed || muxed.id === 0n) throw new Error('This address is not right. Nothing was paid.')
  if (!token) throw new Error('A deposit address cannot be paid in this asset. Nothing was paid.')
  if (amount <= 0n || amount > MOST) throw new Error('This amount cannot be paid. Nothing was paid.')
  const { passphrase, bid } = DEPOSIT_NETWORKS[network]
  return new TransactionBuilder(account, { fee: String(bid(stats)), networkPassphrase: passphrase })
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

/** What was asked for, and by whom: what the finished bytes are compared with. */
export interface Asked extends Money {
  address: string
  key: Keypair
  /** The number the account's next transaction has. */
  sequence: string
}

/**
 * Throws, with nothing signed, unless `bytes` are one transfer of exactly what was
 * asked, to that address with its number in both of its places, by that account
 * and with nobody else's agreement, and offer no more than `fee`.
 */
export function checkBytes(network: VeilNetworkName, bytes: Uint8Array, { address, key, asset, amount, sequence }: Asked, fee: number, until: string): void {
  const isIt = () => {
    const { withId, plain } = inACall(address)
    const { bytes: readable, times } = swapped(bytes, withId, plain)
    if (times !== 2) return false
    const tx = new Transaction(Buffer.from(joined(TRANSACTION_TAG, readable, [0, 0, 0, 0])).toString('base64'), DEPOSIT_NETWORKS[network].passphrase)
    const payer = key.publicKey()
    if (tx.source !== payer || tx.sequence !== sequence || Number(tx.fee) !== fee || tx.memo.type !== 'none') return false
    if (tx.timeBounds?.minTime !== '0' || tx.timeBounds.maxTime !== until || until === '0' || tx.operations.length !== 1) return false
    const [op] = tx.operations
    if (op.type !== 'invokeHostFunction' || op.source !== undefined || op.func.switch().name !== 'hostFunctionTypeInvokeContract') return false
    const call = op.func.invokeContract()
    const [from, to, units, ...more] = call.args().map((arg): unknown => scValToNative(arg))
    if (Address.fromScAddress(call.contractAddress()).toString() !== tokenOf(network, asset) || call.functionName().toString() !== 'transfer') return false
    if (from !== payer || to !== decodeMuxedContract(address)!.contract || units !== amount || more.length > 0) return false
    // One agreement: the payer's own, given by signing this transaction, to this very call and to nothing under it.
    const [agreed, ...others] = op.auth ?? []
    if (!agreed || others.length > 0 || agreed.credentials().switch().name !== 'sorobanCredentialsSourceAccount') return false
    const root = agreed.rootInvocation()
    if (root.function().switch().name !== 'sorobanAuthorizedFunctionTypeContractFn' || root.subInvocations().length > 0) return false
    return root.function().contractFn().toXDR('base64') === call.toXDR('base64')
  }
  let asAsked = false
  try {
    asAsked = isIt()
  } catch {
    // Not a shape that is made here.
  }
  if (!asAsked) throw new Error('The payment that was made is not the one you asked for, so it was not signed. Nothing was paid.')
}

/** `raw`, from plainPayment, as its simulation found it, paying the address itself, and signed for `network`. `plain` is the same to the plain contract, for the SDK to read. */
export function signPayment(network: VeilNetworkName, raw: Transaction, sim: rpc.Api.SimulateTransactionSuccessResponse, asked: Asked): Signed & { plain: Transaction } {
  const { passphrase, margin, mostFee } = DEPOSIT_NETWORKS[network]
  if (raw.networkPassphrase !== passphrase) throw new Error(ANOTHER_NETWORK)
  const tooDear = () => new Error(
    mostFee === null
      ? 'Stellar’s test network is too busy for this just now. Nothing was paid. Try again later.'
      : `Stellar’s fee for this payment is over ${formatUnits(BigInt(mostFee))} XLM just now, far more than usual. Nothing was paid. Try again later.`,
  )
  if (mostFee !== null && Number(sim.minResourceFee) > mostFee) throw tooDear()
  const assembled = assembleCall(raw, sim)
  // A fee above what its own field holds takes a fee bump, which the SDK would have to read this transaction for.
  if (mostItCosts(assembled) !== Number(assembled.fee)) throw tooDear()
  const plain = roomIn(assembled, margin)
  // More work than the transaction's own fields can hold.
  if (!plain) throw tooDear()
  const fee = Number(plain.fee)
  if (mostFee !== null && fee > mostFee) throw tooDear()
  const bytes = withMuxedRecipient(plain, asked.address)
  checkBytes(network, bytes, asked, fee, raw.timeBounds?.maxTime ?? '0')
  return { ...signedFor(network, bytes, asked.key), plain }
}

// ── Talking to the network ─────────────────────────────────────────────────────

export const question = (network: VeilNetworkName, method: string, params: object, signal?: AbortSignal) => ask(NETWORKS[network].rpcUrl, method, params, signal)

async function entryOf(network: VeilNetworkName, key: Keypair, signal?: AbortSignal): Promise<xdr.AccountEntry | null> {
  const ledgerKey = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: key.xdrPublicKey() }))
  const { entries } = (await question(network, 'getLedgerEntries', { keys: [ledgerKey.toXDR('base64')] }, signal)) as { entries?: { xdr: string }[] }
  return entries?.length ? xdr.LedgerEntryData.fromXDR(entries[0].xdr, 'base64').account() : null
}

/** The account as the RPC knows it, or null while it does not. */
export async function accountOf(network: VeilNetworkName, key: Keypair, signal?: AbortSignal): Promise<Account | null> {
  const entry = await entryOf(network, key, signal)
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

/** Sends a signed transaction, to the network it was signed for, and waits until it is in a ledger. `why` makes the error to throw when it is known not to have gone through. */
export async function sendSigned({ network, hash, envelope }: Signed, why: (said: NotTaken) => Error, signal?: AbortSignal): Promise<void> {
  stopWhenTold(signal)
  const until = Math.floor(Date.now() / 1000) + TX_VALID_SECONDS
  let left = Infinity
  let onSending: string | undefined
  /** One of the tries got no answer, and may have been taken whatever the next one says. */
  let unheard = false
  const notKnown = () => new UnconfirmedTransactionError(UNCONFIRMED_MESSAGE, hash, until)
  // From here on it may go through whatever is heard, so `signal` stops the waiting alone.
  for (let tries = 1; ; tries++) {
    let answer: { status?: unknown; errorResultXdr?: string }
    try {
      // Sent twice, it still counts once: it has one hash.
      answer = (await ask(NETWORKS[network].rpcUrl, 'sendTransaction', { transaction: envelope }, signal, () => { unheard = true })) as typeof answer
    } catch {
      if (signal?.aborted) throw notKnown()
      // The answer got lost, and the payment perhaps did not: it is looked up until its time is over.
      break
    }
    // An answer with nothing in it says no more than one that got lost.
    if (!answer?.status) break
    if (answer.status === 'PENDING' || answer.status === 'DUPLICATE') break
    if (answer.status === 'TRY_AGAIN_LATER' && tries < 5) {
      await wait(LOOK_AGAIN_MS, signal)
      continue
    }
    // An answer that got lost on the way is asked for again, and then the first
    // try may be what used the account's number. So its hash is looked up, and when a
    // try is known to be lost, until its time is over: "nothing was sent" would be a guess.
    onSending = answer.errorResultXdr
    if (!unheard) left = SEQUENCE_USED_POLLS
    break
  }
  // Some seconds more, for the ledger that closes after its time.
  while (Date.now() / 1000 < until + 15) {
    await wait(LOOK_AGAIN_MS, signal)
    stopWhenTold(signal)
    // Only the status and the result are read: the envelope in the answer holds the W address.
    const answer = (await question(network, 'getTransaction', { hash }, signal).catch(() => null)) as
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

/** Said when the RPC is another network's than the payment is for. */
const ANOTHER_NETWORK = 'Veil reached another network than this payment is for. Nothing was paid. Load the page again, then try once more.'

/** The token's own codes for a balance that is too small, or that is not there. */
const NOT_ENOUGH = /Error\(Contract, #1[03]\)/

export interface DepositPayment extends Money {
  /** The network it is made on, as it stood on the review. */
  network: VeilNetworkName
  /** The address to pay, W…. */
  address: string
  /** The account that pays, and signs. The passkey was asked for before this. */
  key: Keypair
  /** The hashes of the payments to this address that had gone through when this one was approved. */
  known: readonly string[]
  /** Told the hash just before it is sent: from then on it may go through. */
  onSending: (hash: string) => void
}

/** A fee in XLM, rounded up: to whole ones when it is large, else to the second decimal. */
const needed = (fee: bigint) => (fee > 10_000_000n ? (fee + 9_999_999n) / 10_000_000n : formatUnits(((fee + 99_999n) / 100_000n) * 100_000n))

/**
 * Pays a deposit address from the spending account, once. Resolves with the hash
 * when it is in a ledger. Throws an UnconfirmedTransactionError when it may still
 * go through, and otherwise what a person can read, when nothing was paid.
 */
export async function payDepositAddress({ network, address, key, asset, amount, known, onSending }: DepositPayment): Promise<string> {
  const { passphrase: expected, name, asksFees, realMoney } = DEPOSIT_NETWORKS[network]
  if (!depositsAreOpen(network)) throw new Error(DEPOSITS_CLOSED)
  if (NETWORKS[network].networkPassphrase !== expected) throw new Error(ANOTHER_NETWORK)
  if (!contractAddressesWork(network)) throw new Error(`${CONTRACT_KIND_CLOSED} Nothing was paid.`)
  const tooMuch = tooMuchAtOnce(network, asset, amount)
  if (tooMuch) throw new Error(`${tooMuch} Nothing was paid.`)
  const muxed = decodeMuxedContract(address)

  // And the RPC itself says which network it is: its address can be set to another one when the site is built.
  const noAnswer = () => new Error(`${name} did not answer. Nothing was paid. Try again in a moment.`)
  const [{ passphrase }, entry, payee, stats] = await Promise.all([
    question(network, 'getNetwork', {}) as Promise<{ passphrase?: unknown }>,
    entryOf(network, key),
    muxed ? payeeOn(network, muxed.contract) : null,
    // Without them it bids what the wallet always does.
    asksFees ? (question(network, 'getFeeStats', {}).catch(() => null) as Promise<FeeStats | null>) : null,
  ]).then((answers) => { if (!answers[0]) throw noAnswer(); return answers }).catch(() => { throw noAnswer() })
  if (passphrase !== expected) throw new Error(ANOTHER_NETWORK)
  if (payee !== null && payee !== 'ready') throw new Error(`${CANNOT_PAY[payee]} Nothing was paid.`)
  if (!entry) throw new Error(realMoney ? 'Your spending account has no XLM yet, and it needs a little for the fee. Nothing was paid. Add some XLM to it first.' : EMPTY_TEST_WALLET_MESSAGE)

  const account = new Account(key.publicKey(), entry.seqNum().toString())
  const raw = plainPayment(network, account, address, { asset, amount }, stats)
  const sim = await question(network, 'simulateTransaction', { transaction: raw.toXDR() })
    .then((answer) => rpc.parseRawSimulation(answer as rpc.Api.RawSimulateTransactionResponse))
    // One that cannot be read is no answer either.
    .catch(() => { throw noAnswer() })
  if (!rpc.Api.isSimulationSuccess(sim)) {
    const said = rpc.Api.isSimulationError(sim) ? sim.error : 'no result'
    throw NOT_ENOUGH.test(said) ? new Error(`Your spending account does not have that much ${asset} to send. Nothing was paid.`) : notSent(said)
  }
  if (!sim.result?.auth) throw noAnswer()
  const signed = signPayment(network, raw, sim, { address, key, asset, amount, sequence: (BigInt(entry.seqNum().toString()) + 1n).toString() })
  // The whole fee must be in the account as the payment is made, though most of it comes back.
  // Without it the payment fails in a ledger, each time it is tried, and costs a fee each time.
  const fee = BigInt(signed.plain.fee)
  const most = freeXlm(entry) - fee
  if (most < (asset === 'XLM' ? amount : 0n)) {
    const needs = `about ${needed(fee)} XLM free for its fee, and what is not used comes back`
    throw new Error(
      asset === 'XLM' && most > 0n
        ? `This payment needs ${needs}. So you can send ${formatUnits(most)} XLM at most. Nothing was paid.`
        : `This payment needs ${needs}. Your spending account has less XLM than that. Nothing was paid.`,
    )
  }
  // The last thing before it goes: another tab may have sent one since this one was opened.
  if (inDoubt(address, network)) throw new Error(ONE_IN_DOUBT)
  if (paidMeanwhile(address, network, known)) throw new Error(ONE_MEANWHILE)
  rememberPaid({ network, address, asset, amount, hash: signed.hash, until: Number(signed.plain.timeBounds!.maxTime) })
  onSending(signed.hash)
  await sendSigned(signed, ({ onLedger, onSending: atOnce, tooLate }) => {
    if (tooLate) return new Error(`${name} did not take this payment in time, and it can no longer go through. Nothing was paid. Try again.`)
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
