/**
 * "Pay with test money" on a pay page: a new test account, filled by Friendbot,
 * pays a W address, so that anybody can see it work without a wallet.
 *
 * Testnet only. The network's passphrase is checked before anything else, and
 * every signature is over testnet's passphrase, so none of this could count on
 * mainnet. The account's key is made here, held in memory and never stored.
 *
 * The Stellar SDK (14.x) cannot build, read or sign a transaction that holds a W
 * address (CAP-84). So the payment is built and simulated to the plain contract,
 * which takes the same balance, and then the W address is written over the
 * contract's in the finished bytes. From there on the bytes are handled here and
 * never given back to the SDK.
 */
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  hash as sha256,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { decodeMuxedContract } from '@veil/muxed-contract'
import { assembleCall, feeFits } from '@veil/testnet-fees'

import { depositAssets, type AskedFor, type DepositAsset } from './depositAddresses'
import { NETWORKS } from './network'
import { ask, wait } from './rpcAsk'
import { TX_VALID_SECONDS } from './txValidity'
import { SEQUENCE_USED_POLLS, UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from './txUnconfirmed'
import { formatUnits, parseUnits } from './yield/units'

const TESTNET = NETWORKS.testnet
const XLM = 10_000_000n

/** Paid when nothing says how much. */
const SMALL: Partial<Record<DepositAsset, bigint>> = { XLM: 10n * XLM, USDC: 5n * XLM }
/** Friendbot gives 10,000 XLM. The rest is for the fee, which can be high on testnet. */
const MOST_XLM = 9_000n * XLM
/** Room for the exchange's price to move before the USDC is bought: a tenth. */
const priceRoom = (xlm: bigint) => xlm + xlm / 10n

const LOOKS = 12
const LOOK_AGAIN_MS = 1_000

function stopWhenTold(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Stopped.', 'AbortError')
}

// ── What it can pay ────────────────────────────────────────────────────────

export interface TestMoney {
  asset: DepositAsset
  /** In smallest units (7 decimals). */
  amount: bigint
}

const testUsdc = () => {
  const [code, issuer] = depositAssets('testnet').find((asset) => asset.code === 'USDC')!.event.split(':')
  return new Asset(code, issuer)
}

/** The XLM that buys `amount` of test USDC on the testnet exchange now, or null when that is not on offer. */
async function costInXlm(amount: bigint, signal?: AbortSignal): Promise<bigint | null> {
  const usdc = testUsdc()
  const query = new URLSearchParams({
    source_assets: 'native',
    destination_asset_type: 'credit_alphanum4',
    destination_asset_code: usdc.getCode(),
    destination_asset_issuer: usdc.getIssuer(),
    destination_amount: formatUnits(amount),
  })
  try {
    const response = await fetch(`${TESTNET.horizonUrl}/paths/strict-receive?${query}`, { signal })
    if (!response.ok) return null
    const { _embedded } = (await response.json()) as { _embedded?: { records?: { source_amount?: unknown; path?: unknown[] }[] } }
    // The direct trade only: it is the one that is made.
    const direct = _embedded?.records?.find(({ path }) => path?.length === 0)
    return direct ? parseUnits(String(direct.source_amount)) : null
  } catch {
    return null
  }
}

/**
 * What a test account would pay for what an address asks, or null when it cannot,
 * and the button should not be there: on mainnet, for EURC, which only Circle's
 * own page gives out, and for more than Friendbot's money covers. XLM is what is
 * asked, or a little of it when any asset will do. USDC is bought on the testnet
 * exchange, so that is asked first.
 */
export async function testMoneyFor(networkPassphrase: string, asked: AskedFor, signal?: AbortSignal): Promise<TestMoney | null> {
  if (networkPassphrase !== Networks.TESTNET) return null
  const asset = asked.asset ?? 'XLM'
  const amount = asked.amount ?? SMALL[asset]
  if (amount === undefined || amount <= 0n) return null
  if (asset === 'XLM') return amount <= MOST_XLM ? { asset, amount } : null
  if (asset !== 'USDC') return null
  const cost = await costInXlm(amount, signal)
  return cost !== null && priceRoom(cost) <= MOST_XLM ? { asset, amount } : null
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
export function signedForTestnet(txBytes: Uint8Array, key: Keypair): { hash: string; envelope: string } {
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

// ── Talking to testnet ─────────────────────────────────────────────────────

const question = (method: string, params: object, signal?: AbortSignal) => ask(TESTNET.rpcUrl, method, params, signal)

/** The account as the RPC knows it, or null while it does not: Friendbot is done a moment before every node is. */
async function accountOf(key: Keypair, signal?: AbortSignal): Promise<Account | null> {
  const ledgerKey = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: key.xdrPublicKey() }))
  const { entries } = (await question('getLedgerEntries', { keys: [ledgerKey.toXDR('base64')] }, signal)) as { entries?: { xdr: string }[] }
  if (!entries?.length) return null
  return new Account(key.publicKey(), xdr.LedgerEntryData.fromXDR(entries[0].xdr, 'base64').account().seqNum().toString())
}

/** Sends a signed transaction and waits until it is in a ledger. */
async function sendAndWait({ hash, envelope }: { hash: string; envelope: string }, refused: string, signal?: AbortSignal): Promise<void> {
  stopWhenTold(signal)
  const until = Math.floor(Date.now() / 1000) + TX_VALID_SECONDS
  let left = Infinity
  const notKnown = () => new UnconfirmedTransactionError(UNCONFIRMED_MESSAGE, hash, until)
  // From here on it may go through whatever is heard, so `signal` stops the waiting alone.
  for (let tries = 1; ; tries++) {
    let status: unknown
    try {
      // Sent twice, it still counts once: it has one hash.
      status = ((await question('sendTransaction', { transaction: envelope }, signal)) as { status?: unknown }).status
    } catch {
      throw notKnown()
    }
    if (status === 'PENDING' || status === 'DUPLICATE') break
    if (status === 'TRY_AGAIN_LATER' && tries < 5) {
      await wait(LOOK_AGAIN_MS, signal)
      continue
    }
    // An answer that got lost on the way is asked for again, and then the first
    // try may be what used the account's number. So its hash is looked up.
    left = SEQUENCE_USED_POLLS
    break
  }
  while (Date.now() / 1000 < until + 5) {
    await wait(LOOK_AGAIN_MS, signal)
    stopWhenTold(signal)
    // Only the status is read: the envelope in the answer holds the W address.
    const answer = (await question('getTransaction', { hash }, signal).catch(() => null)) as { status?: unknown } | null
    if (answer?.status === 'SUCCESS') return
    if (answer?.status === 'FAILED' || --left <= 0) throw new Error(refused)
  }
  throw notKnown()
}

/** A new account with Friendbot's test XLM in it. */
async function newTestAccount(signal?: AbortSignal): Promise<{ key: Keypair; account: Account }> {
  const nothing = 'The test network gave no test money just now. Nothing was paid. Try again in a moment.'
  const key = Keypair.random()
  const response = await fetch(`${TESTNET.friendbotUrl}/?addr=${key.publicKey()}`, { signal }).catch(() => null)
  stopWhenTold(signal)
  if (!response?.ok) throw new Error(nothing)
  for (let looks = 0; looks < LOOKS; looks++) {
    const account = await accountOf(key, signal).catch(() => null)
    stopWhenTold(signal)
    if (account) return { key, account }
    await wait(LOOK_AGAIN_MS, signal)
  }
  throw new Error(nothing)
}

/** Buys `amount` of test USDC on the testnet exchange, the way lib/payPerUse.ts does. */
async function buyTestUsdc(key: Keypair, account: Account, amount: bigint, signal?: AbortSignal): Promise<void> {
  const none = 'The test network’s exchange has no test USDC on offer just now. Nothing was paid. Try again later.'
  const cost = await costInXlm(amount, signal)
  stopWhenTold(signal)
  if (cost === null || priceRoom(cost) > MOST_XLM) throw new Error(none)
  const usdc = testUsdc()
  const tx = new TransactionBuilder(account, { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: formatUnits(priceRoom(cost)),
        destination: key.publicKey(),
        destAsset: usdc,
        destAmount: formatUnits(amount),
        path: [],
      }),
    )
    .setTimeout(TX_VALID_SECONDS)
    .build()
  tx.sign(key)
  await sendAndWait({ hash: tx.hash().toString('hex'), envelope: tx.toXDR() }, none, signal)
}

/** The payment, signed and ready to send: a SAC transfer of `amount` from `account` to `address`. */
async function payment(key: Keypair, account: Account, address: string, { asset, amount }: TestMoney, signal?: AbortSignal) {
  const { contract } = decodeMuxedContract(address)!
  const token = depositAssets('testnet').find((one) => one.code === asset)!.contract
  const call = new Contract(token).call(
    'transfer',
    new Address(key.publicKey()).toScVal(),
    new Address(contract).toScVal(),
    nativeToScVal(amount, { type: 'i128' }),
  )
  const raw = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(call)
    .setTimeout(TX_VALID_SECONDS)
    .build()

  for (let looks = 1; ; looks++) {
    const answer = (await question('simulateTransaction', { transaction: raw.toXDR() }, signal).catch(() => null)) as rpc.Api.RawSimulateTransactionResponse | null
    stopWhenTold(signal)
    const sim = answer && rpc.parseRawSimulation(answer)
    if (sim && rpc.Api.isSimulationSuccess(sim)) {
      if (!feeFits(sim)) throw new Error('Stellar’s test network is too busy for this just now. Nothing was paid. Try again later.')
      return signedForTestnet(withMuxedRecipient(withRoom(assembleCall(raw, sim)), address), key)
    }
    // A node that is a moment behind does not know the money yet.
    if (looks >= 5) throw new Error('The test network did not take this payment. Nothing was paid. Try again in a moment.')
    await wait(LOOK_AGAIN_MS, signal)
  }
}

// ── The button ─────────────────────────────────────────────────────────────

/** 'account': asking Friendbot. 'buying': getting test USDC. 'paying': the payment itself, until it is in a ledger. */
export type TestPayStep = 'account' | 'buying' | 'paying'

export interface TestPaid extends TestMoney {
  hash: string
  /** The test account that paid, G…. */
  from: string
}

/**
 * Pays `address` (W…) from a new test account, with what testMoneyFor said.
 * About 12 seconds, and a few more for USDC. Throws a sentence a person can read;
 * an UnconfirmedTransactionError when it may still go through; and an AbortError
 * when told to stop, which does not take back what was sent.
 */
export async function payWithTestMoney(
  networkPassphrase: string,
  address: string,
  money: TestMoney,
  { signal, onStep }: { signal?: AbortSignal; onStep?: (step: TestPayStep) => void } = {},
): Promise<TestPaid> {
  const notHere = 'Test money works on the test network alone. Nothing was paid.'
  if (networkPassphrase !== Networks.TESTNET || TESTNET.networkPassphrase !== Networks.TESTNET) throw new Error(notHere)
  if (!decodeMuxedContract(address)) throw new Error('This address is not right. Nothing was paid.')
  if (money.amount <= 0n || !(money.asset in SMALL)) throw new Error('A test account cannot pay this. Nothing was paid.')
  stopWhenTold(signal)
  // And the RPC itself says so: its address can be set to another one when the site is built.
  const { passphrase } = (await question('getNetwork', {}, signal).catch(() => {
    stopWhenTold(signal)
    throw new Error('The test network did not answer. Nothing was paid. Try again in a moment.')
  })) as { passphrase?: unknown }
  if (passphrase !== Networks.TESTNET) throw new Error(notHere)

  onStep?.('account')
  const { key, account } = await newTestAccount(signal)
  if (money.asset === 'USDC') {
    onStep?.('buying')
    await buyTestUsdc(key, account, money.amount, signal).catch((error) => {
      // Only the purchase was sent. Its hash must not be taken for the payment's.
      stopWhenTold(signal)
      if (!(error instanceof UnconfirmedTransactionError)) throw error
      throw new Error('The test network did not say whether the test account got its USDC. Nothing was paid. Try again in a moment.')
    })
  }
  onStep?.('paying')
  const signed = await payment(key, account, address, money, signal)
  await sendAndWait(signed, 'The test network refused this payment. Nothing was paid. Try again in a moment.', signal)
  return { ...money, hash: signed.hash, from: key.publicKey() }
}
