/**
 * "Pay with test money" on a pay page: a new test account, filled by Friendbot,
 * pays a W or an M address, so that anybody can see it work without a wallet.
 *
 * Testnet only. The network's passphrase is checked before anything else, and
 * every signature is over testnet's passphrase, so none of this could count on
 * mainnet. The account's key is made here, held in memory and never stored.
 * How a W address is paid is in lib/muxedPayment.ts, which Send uses too. An M
 * address is paid with one classic payment, whose bytes are checked as Send's are
 * (lib/spendingPayment.ts).
 */
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk'
import { decodeMuxedContract } from '@veil/muxed-contract'

import { depositAssets, type AskedFor, type DepositAsset } from './depositAddresses'
import { LOOK_AGAIN_MS, accountOf, plainPayment, question, sendSigned, signPayment, stopWhenTold, type Money, type Signed } from './muxedPayment'
import { NETWORKS } from './network'
import { wait } from './rpcAsk'
import { decodeSpendingAddress } from './spendingAddress'
import { accountToPay, cannotTake, checkedPayment, type PaidAsset } from './spendingPayment'
import { TX_VALID_SECONDS } from './txValidity'
import { UnconfirmedTransactionError } from './txUnconfirmed'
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

// ── What it can pay ────────────────────────────────────────────────────────

export type TestMoney = Money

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

// ── Talking to testnet ─────────────────────────────────────────────────────

/** A new account with Friendbot's test XLM in it. */
async function newTestAccount(signal?: AbortSignal): Promise<{ key: Keypair; account: Account }> {
  const nothing = 'The test network gave no test money just now. Nothing was paid. Try again in a moment.'
  const key = Keypair.random()
  const response = await fetch(`${TESTNET.friendbotUrl}/?addr=${key.publicKey()}`, { signal }).catch(() => null)
  stopWhenTold(signal)
  if (!response?.ok) throw new Error(nothing)
  for (let looks = 0; looks < LOOKS; looks++) {
    const account = await accountOf('testnet', key, signal).catch(() => null)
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
  await sendSigned({ network: 'testnet', hash: tx.hash().toString('hex'), envelope: tx.toXDR() }, () => new Error(none), signal)
}

/** The payment, signed and ready to send: a SAC transfer of `money` from `account` to `address`. */
async function payment(key: Keypair, account: Account, address: string, money: TestMoney, signal?: AbortSignal): Promise<Signed> {
  const raw = plainPayment('testnet', account, address, money)
  for (let looks = 1; ; looks++) {
    const answer = (await question('testnet', 'simulateTransaction', { transaction: raw.toXDR() }, signal).catch(() => null)) as rpc.Api.RawSimulateTransactionResponse | null
    stopWhenTold(signal)
    const sim = answer && rpc.parseRawSimulation(answer)
    if (sim && rpc.Api.isSimulationSuccess(sim)) return signPayment('testnet', raw, sim, { ...money, address, key, sequence: account.sequenceNumber() })
    // A node that is a moment behind does not know the money yet.
    if (looks >= 5) throw new Error('The test network did not take this payment. Nothing was paid. Try again in a moment.')
    await wait(LOOK_AGAIN_MS, signal)
  }
}

/** The bid of a classic payment, in stroops: 0.01 test XLM, so that a busy ledger takes it. */
const CLASSIC_BID = '100000'

/** `money` as an asset with its issuer: the very one that the owner of an address sees come in. */
const assetOf = ({ asset }: TestMoney): PaidAsset => ({ code: asset, issuer: asset === 'XLM' ? null : testUsdc().getIssuer() })

/** The same to an M address: one classic payment, with the number in its destination. */
function classicPayment(key: Keypair, account: Account, address: string, money: TestMoney): Signed {
  const asset = assetOf(money)
  const sequence = (BigInt(account.sequenceNumber()) + 1n).toString()
  const built = new TransactionBuilder(account, { fee: CLASSIC_BID, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: address, asset: asset.issuer ? new Asset(asset.code, asset.issuer) : Asset.native(), amount: formatUnits(money.amount) }))
    .setTimeout(TX_VALID_SECONDS)
    .build()
  const tx = checkedPayment(built.toXDR(), { network: 'testnet', address, asset, amount: money.amount, payer: key.publicKey(), sequence, bid: CLASSIC_BID, veilFee: null })
  tx.sign(key)
  return { network: 'testnet', hash: tx.hash().toString('hex'), envelope: tx.toXDR() }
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
 * Pays `address` (W… or M…) from a new test account, with what testMoneyFor said.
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
  const toAccount = decodeSpendingAddress(address)
  if (!toAccount && !decodeMuxedContract(address)) throw new Error('This address is not right. Nothing was paid.')
  if (money.amount <= 0n || !(money.asset in SMALL)) throw new Error('A test account cannot pay this. Nothing was paid.')
  stopWhenTold(signal)
  // And the RPC itself says so: its address can be set to another one when the site is built.
  const { passphrase } = (await question('testnet', 'getNetwork', {}, signal).catch(() => {
    stopWhenTold(signal)
    throw new Error('The test network did not answer. Nothing was paid. Try again in a moment.')
  })) as { passphrase?: unknown }
  if (passphrase !== Networks.TESTNET) throw new Error(notHere)

  if (toAccount) {
    // Before any test money is asked for: a payment cannot open the account, nor make it hold USDC.
    const payee = await accountToPay('testnet', toAccount.account)
    stopWhenTold(signal)
    const why = payee.is === 'unknown' ? 'The test network did not answer.' : cannotTake('testnet', payee, assetOf(money), money.amount)
    if (why) throw new Error(`${why} Nothing was paid.${payee.is === 'unknown' ? ' Try again in a moment.' : ''}`)
  }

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
  const signed = toAccount ? classicPayment(key, account, address, money) : await payment(key, account, address, money, signal)
  await sendSigned(signed, () => new Error('The test network refused this payment. Nothing was paid. Try again in a moment.'), signal)
  return { ...money, hash: signed.hash, from: key.publicKey() }
}
