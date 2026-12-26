/**
 * Send's payment to a deposit address (W…): what is signed and sent, and all that
 * must stop it before that. Nothing here reaches a network.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Address, Keypair, Networks, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

import { depositAssets } from '../depositAddresses'
import { depositsPaidIn, depositsPaidText, forgetDepositsPaid, inDoubt } from '../depositsPaid'
import { CONTRACT_KIND_CLOSED } from '../depositToPay'
import { payDepositAddress, type DepositPayment } from '../muxedPayment'
import { NETWORKS } from '../network'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import { accountEntry, json, muxedIn, plainIn, readSent, simulateTransfer, times } from './fixtures/testnetPayment'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7))
const W = encodeMuxedContract(WALLET, 5620533065461950526n)
const key = Keypair.random()
const onSending = jest.fn()

const net = {
  passphrase: Networks.TESTNET as string,
  account: true,
  refusal: null as string | null,
  resourceFee: null as string | null,
  sent: { status: 'PENDING' } as { status: string; errorResultXdr?: string } | 'lost',
  looked: { status: 'SUCCESS' } as { status: string; resultXdr?: string; latestLedgerCloseTime?: string },
  /** Looks that find nothing before `looked`. */
  lateBy: 0,
  stroops: undefined as string | undefined,
  asked: [] as string[],
  transactions: [] as Buffer[],
}

async function network(url: string, init: { body: string }) {
  expect(url).toBe(NETWORKS.testnet.rpcUrl)
  const { method, params } = JSON.parse(init.body)
  net.asked.push(method)
  if (method === 'getNetwork') return json({ result: { passphrase: net.passphrase } })
  if (method === 'getLedgerEntries') return json({ result: { entries: net.account ? [{ xdr: accountEntry(params.keys[0], net.stroops) }] : [] } })
  if (method === 'simulateTransaction') {
    if (net.refusal) return json({ result: { error: net.refusal, latestLedger: 100, events: [] } })
    const found = simulateTransfer(params.transaction)
    if (!net.resourceFee) return json({ result: found })
    const data = xdr.SorobanTransactionData.fromXDR(found.transactionData, 'base64')
    data.resourceFee(xdr.Int64.fromString(net.resourceFee))
    return json({ result: { ...found, minResourceFee: net.resourceFee, transactionData: data.toXDR('base64') } })
  }
  if (method === 'sendTransaction') {
    // Breaks: the page is closed while it is sent, and the payment is offered again.
    expect(onSending).toHaveBeenCalledTimes(1)
    net.transactions.push(Buffer.from(params.transaction, 'base64'))
    if (net.sent === 'lost') throw new TypeError('Failed to fetch')
    return json({ result: net.sent })
  }
  if (method === 'getTransaction' && net.lateBy-- > 0) return json({ result: { status: 'NOT_FOUND' } })
  if (method === 'getTransaction') return json({ result: net.looked })
  throw new Error(`Not asked for here: ${method}`)
}

const resultOf = (result: xdr.TransactionResultResult) =>
  new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('0'), result, ext: new xdr.TransactionResultExt(0) }).toXDR('base64')

let now = 1_797_000_000_000
beforeEach(() => {
  Object.assign(net, {
    passphrase: Networks.TESTNET, account: true, refusal: null, resourceFee: null,
    sent: { status: 'PENDING' }, looked: { status: 'SUCCESS' }, asked: [], transactions: [], lateBy: 0, stroops: undefined,
  })
  forgetDepositsPaid()
  onSending.mockReset()
  global.fetch = network as unknown as typeof fetch
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void, ms: number) => {
    if (ms >= 15_000) return 0
    now += ms
    void Promise.resolve().then(run)
    return 0
  }) as never)
})
afterEach(() => jest.restoreAllMocks())

const pay = (how: Partial<DepositPayment> = {}) =>
  payDepositAddress({ network: 'testnet', address: W, key, asset: 'XLM', amount: 123_456_789n, known: [], onSending, ...how })

/** What was sent, in the token's own words. */
function sent(address = W) {
  expect(net.transactions).toHaveLength(1)
  const { digest, tx } = readSent(net.transactions[0], address, key.publicKey())
  expect(tx.operations).toHaveLength(1)
  const call = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract()
  return { digest, tx, token: Address.fromScAddress(call.contractAddress()).toString(), method: call.functionName().toString(), args: call.args().map(scValToNative) }
}

describe('a payment to a deposit address', () => {
  it('is one transfer of exactly that amount, to that wallet and with that number, and is told before it is sent', async () => {
    const hash = await pay()
    const { digest, tx, token, method, args } = sent()
    expect({ token, method, args }).toEqual({ token: depositAssets('testnet')[0].contract, method: 'transfer', args: [key.publicKey(), WALLET, 123_456_789n] })
    expect(tx).toMatchObject({ source: key.publicKey(), sequence: '42' })
    // Breaks: the money comes in without a name, because the number was lost on the way.
    expect(times(net.transactions[0], muxedIn(W))).toBe(2)
    expect(times(net.transactions[0], plainIn(W))).toBe(1)
    expect(hash).toBe(digest)
    expect(onSending.mock.calls).toEqual([[digest]])
  })

  // Breaks: at the smallest bid a busy network takes the payment, and then leaves it out of every ledger until its time is over.
  it('bids more for its place in a ledger than most do', async () => {
    await pay()
    const { tx } = sent()
    const forStorage = tx.toEnvelope().v1().tx().ext().sorobanData().resourceFee().toString()
    expect(Number(tx.fee) - Number(forStorage)).toBe(1_000_000)
  })

  it.each([1n, 9_007_199_254_740_993n, 2n ** 63n - 1n])('keeps every digit of %s', async (amount) => {
    await pay({ amount, asset: 'USDC' })
    expect(sent().args[2]).toBe(amount)
  })

  it.each(depositAssets('testnet').map(({ code, contract }) => [code, contract] as const))('pays %s through its own contract', async (asset, contract) => {
    await pay({ asset })
    expect(sent().token).toBe(contract)
  })

  it('carries the largest number an address can have', async () => {
    const last = encodeMuxedContract(WALLET, 2n ** 64n - 1n)
    await pay({ address: last })
    expect(times(net.transactions[0], muxedIn(last))).toBe(2)
  })

  // Breaks: real money goes out to an address that nobody has tried with it.
  it('is never made on mainnet, and nothing is even asked', async () => {
    await expect(pay({ network: 'mainnet' })).rejects.toThrow(CONTRACT_KIND_CLOSED)
    expect(net.asked).toEqual([])
    expect(onSending).not.toHaveBeenCalled()
  })

  it('is not made when the RPC turns out to be another network’s', async () => {
    net.passphrase = Networks.PUBLIC
    await expect(pay()).rejects.toThrow(/another network than this payment is for. Nothing was paid/)
    expect(net.asked).not.toContain('simulateTransaction')
  })

  it.each([
    ['an address that is not one', { address: `${W.slice(0, -1)}${W.endsWith('A') ? 'B' : 'A'}` }, /address is not right/],
    ['a plain wallet address', { address: WALLET }, /address is not right/],
    ['the number 0, which is on nobody’s list', { address: encodeMuxedContract(WALLET, 0n) }, /address is not right/],
    ['nothing', { amount: 0n }, /amount/],
    ['less than nothing', { amount: -1n }, /amount/],
    ['more than a balance can be', { amount: 2n ** 63n }, /amount/],
    ['an asset whose payments nobody would see', { asset: 'AQUA' as never }, /in this asset/],
  ])('refuses %s before it signs', async (_, how, why) => {
    await expect(pay(how)).rejects.toThrow(why)
    expect(net.transactions).toEqual([])
    expect(onSending).not.toHaveBeenCalled()
  })

  it('says so when the account is empty, or has too little of the asset', async () => {
    net.account = false
    await expect(pay()).rejects.toThrow(/empty, so nothing was sent/)
    Object.assign(net, { account: true, refusal: 'HostError: Error(Contract, #10) balance is not sufficient' })
    await expect(pay({ asset: 'USDC' })).rejects.toThrow('Your spending account does not have that much USDC to send. Nothing was paid.')
    net.refusal = 'HostError: Error(Budget, ExceededLimit)'
    await expect(pay()).rejects.toThrow(/did not go through, and nothing moved/)
    expect(onSending).not.toHaveBeenCalled()
  })

  it('is not signed with a fee that does not fit in it', async () => {
    net.resourceFee = '4200000000'
    await expect(pay()).rejects.toThrow(/too busy.*Nothing was paid/)
    expect(onSending).not.toHaveBeenCalled()
  })

  it('may have gone through when the network does not say, and is not sent again', async () => {
    net.looked = { status: 'NOT_FOUND' }
    const doubt = await pay().catch((error) => error)
    expect(doubt).toBeInstanceOf(UnconfirmedTransactionError)
    expect(doubt.hash).toBe(sent().digest)
  })

  it('may have gone through when the connection went as it was sent', async () => {
    Object.assign(net, { sent: 'lost', looked: { status: 'NOT_FOUND' } })
    const doubt = await pay().catch((error) => error)
    expect(doubt).toBeInstanceOf(UnconfirmedTransactionError)
    // Asked again after a lost answer, but always for the very same payment.
    expect(new Set(net.transactions.map(String)).size).toBe(1)
    expect(doubt.hash).toBe(onSending.mock.calls[0][0])
  })

  it('is looked up when its number was used, and in doubt when it is not found', async () => {
    net.sent = { status: 'ERROR', errorResultXdr: resultOf(xdr.TransactionResultResult.txBadSeq()) }
    const hash = await pay()
    expect(hash).toBe(sent().digest)
    Object.assign(net, { looked: { status: 'NOT_FOUND' }, transactions: [] })
    onSending.mockReset()
    forgetDepositsPaid()
    const doubt = await pay().catch((error) => error)
    expect(doubt).toBeInstanceOf(UnconfirmedTransactionError)
    expect(doubt.hash).toBe(sent().digest)
  })

  it('is in doubt when the node was too busy to say why it did not take it', async () => {
    Object.assign(net, { sent: { status: 'TRY_AGAIN_LATER' }, looked: { status: 'NOT_FOUND' } })
    await expect(pay()).rejects.toBeInstanceOf(UnconfirmedTransactionError)
  })

  it('says what the fee needs when the account cannot pay it', async () => {
    Object.assign(net, { sent: { status: 'ERROR', errorResultXdr: resultOf(xdr.TransactionResultResult.txInsufficientBalance()) }, looked: { status: 'NOT_FOUND' } })
    await expect(pay()).rejects.toThrow(/needs 11 test XLM free for the fee.*Nothing was sent/)
  })

  it('says that nothing moved when it failed in a ledger', async () => {
    net.looked = { status: 'FAILED', resultXdr: resultOf(xdr.TransactionResultResult.txBadAuth()) }
    await expect(pay()).rejects.toThrow(/did not go through. Nothing moved/)
  })
})

describe('a payment whose answer got lost', () => {
  // Breaks: a payment that is in a ledger is called unconfirmed, because Veil stopped looking at once.
  it('is looked up until it is found', async () => {
    Object.assign(net, { sent: 'lost', lateBy: 40 })
    const hash = await pay()
    expect(hash).toBe(onSending.mock.calls[0][0])
  })

  it('is known not to have gone through once its time is over by the network’s own clock', async () => {
    Object.assign(net, { sent: 'lost', looked: { status: 'NOT_FOUND', latestLedgerCloseTime: String(Math.ceil(now / 1000) + 3_600) } })
    const failure = await pay().catch((error) => error)
    expect(failure).not.toBeInstanceOf(UnconfirmedTransactionError)
    expect(failure.message).toMatch(/can no longer go through. Nothing was paid/)
    expect(inDoubt(W, 'testnet')).toBeNull()
  })

  // Breaks: 10 XLM are paid for a request of 5.
  it('stands in the way of another payment to the same address, and of none to others', async () => {
    net.looked = { status: 'NOT_FOUND' }
    await expect(pay()).rejects.toBeInstanceOf(UnconfirmedTransactionError)
    const first = onSending.mock.calls[0][0]
    expect(inDoubt(W, 'testnet')).toMatchObject({ hash: first, asset: 'XLM', amount: 123_456_789n })
    onSending.mockReset()
    await expect(pay()).rejects.toThrow(/moment ago, and it is not confirmed yet. Nothing more was paid/)
    expect(onSending).not.toHaveBeenCalled()
    expect(net.transactions).toHaveLength(1)

    net.looked = { status: 'SUCCESS' }
    await expect(pay({ address: encodeMuxedContract(WALLET, 5n) })).resolves.toBeTruthy()
  })

  it('is remembered before it is sent, and settled when the network has said what became of it', async () => {
    let whenSent = ''
    const real = global.fetch
    global.fetch = (async (url: string, init: { body: string }) => {
      if (init.body.includes('sendTransaction')) whenSent = depositsPaidText()
      return real(url, init as never)
    }) as unknown as typeof fetch
    const hash = await pay()
    expect(depositsPaidIn(whenSent)).toMatchObject([{ hash, is: 'sent', address: W }])
    expect(depositsPaidIn(depositsPaidText())).toMatchObject([{ hash, is: 'landed' }])
    expect(inDoubt(W, 'testnet')).toBeNull()
  })
})

describe('the room for its fee', () => {
  const XLM = 10_000_000
  // 2 entries of 0.5 XLM are the reserve, and the fee that is signed is about 10.1 XLM.
  // Breaks: "Max" fails in a ledger, costs a fee, and fails again each time.
  it('is asked for before it is signed, with the most that can be sent', async () => {
    net.stroops = String(20 * XLM)
    await expect(pay({ amount: BigInt(12 * XLM) })).rejects.toThrow(/needs about 11 XLM free for its fee, and what is not used comes back. So you can send 8\.\d+ XLM at most. Nothing was paid/)
    expect(onSending).not.toHaveBeenCalled()
    await expect(pay({ amount: BigInt(8 * XLM) })).resolves.toBeTruthy()
  })

  it.each(['XLM', 'USDC'] as const)('is asked for in words when %s is paid from an account with hardly any XLM', async (asset) => {
    net.stroops = String(5 * XLM)
    await expect(pay({ asset, amount: 1n })).rejects.toThrow(/needs about 11 XLM free for its fee.*has less XLM than that. Nothing was paid/)
    expect(net.transactions).toEqual([])
  })
})
