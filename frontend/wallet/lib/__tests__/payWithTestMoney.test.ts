/**
 * "Pay with test money": the bytes of a payment to a W address, against the
 * stellar CLI's own, and the steps from Friendbot to the ledger. Nothing here
 * reaches a network.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

const mockPayee = jest.fn()
jest.mock('../spendingPayment', () => ({ ...jest.requireActual('../spendingPayment'), accountToPay: mockPayee }))

import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  TransactionBuilder,
  hash,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { decodeMuxedContract, encodeMuxedContract } from '@veil/muxed-contract'

import { depositAssets } from '../depositAddresses'
import { NETWORKS } from '../network'
import { signedFor, withMuxedRecipient } from '../muxedPayment'
import { accountEntry, json, muxedIn, plainIn, readSent, simulateTransfer, times, toPlain } from './fixtures/testnetPayment'
import { encodeSpendingAddress } from '../spendingAddress'
import { payWithTestMoney, testMoneyFor, type TestPayStep } from '../payWithTestMoney'
import { SEQUENCE_USED_POLLS, UnconfirmedTransactionError } from '../txUnconfirmed'

/**
 * What stellar CLI 30.0.1 made on 23 December 2026 of `contract invoke
 * --build-only -- transfer --to W…`, then `tx simulate`: 12.3456789 test XLM to
 * number 5620533065461950526 of a wallet on testnet. Not signed, never sent.
 */
const CLI_ENVELOPE =
  'AAAAAgAAAADBaC2383jIzl3HprOpLVCVqO+OHUT5J1AueKF8TdmpWwAALIAAYZl3AAAABAAAAAAAAAAAAAAAAQAAAAAAAAAYAAAAAAAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UO' +
  'oshCtNHOYQAAAAh0cmFuc2ZlcgAAAAMAAAASAAAAAAAAAADBaC2383jIzl3HprOpLVCVqO+OHUT5J1AueKF8TdmpWwAAABIAAAAFTgAlC08yaD47k3yw/LVbcLbIIuN6iqPRRFdf4MEZ' +
  'kiuSFZNCK+z9ZAAAAAoAAAAAAAAAAAAAAAAHW80VAAAAAQAAAAAAAAAAAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAACHRyYW5zZmVyAAAAAwAAABIAAAAAAAAA' +
  'AMFoLbfzeMjOXcems6ktUJWo744dRPknUC54oXxN2albAAAAEgAAAAVOACULTzJoPjuTfLD8tVtwtsgi43qKo9FEV1/gwRmSK5IVk0Ir7P1kAAAACgAAAAAAAAAAAAAAAAdbzRUAAAAA' +
  'AAAAAQAAAAAAAAABAAAABgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQAAABQAAAABAAAAAgAAAAAAAAAAwWgtt/N4yM5dx6azqS1Qlajvjh1E+SdQLnihfE3ZqVsA' +
  'AAAGAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAAEAAAAAEAAAACAAAADwAAAAdCYWxhbmNlAAAAABIAAAABO5N8sPy1W3C2yCLjeoqj0URXX+DBGZIrkhWTQivs' +
  '/WQAAAABAAQ1BgAAAJAAAAFwAAAAAAAALBwAAAAA'
const CLI_RECIPIENT = encodeMuxedContract('CA5ZG7FQ7S2VW4FWZAROG6UKUPIUIV274DARTERLSIKZGQRL5T6WJU6V', 5620533065461950526n)

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 1))
const W = encodeMuxedContract(WALLET, 2n ** 64n - 1n)
const [XLM, USDC] = depositAssets('testnet')

describe('the bytes of a payment to a W address', () => {
  it('are the stellar CLI’s, byte for byte', () => {
    const cli = Buffer.from(CLI_ENVELOPE, 'base64')
    expect(times(cli, muxedIn(CLI_RECIPIENT))).toBe(2)
    const plain = new Transaction(toPlain(cli, CLI_RECIPIENT).toString('base64'), Networks.TESTNET)
    const made = withMuxedRecipient(plain, CLI_RECIPIENT)
    // The CLI's envelope is the kind (2), the transaction, and no signatures.
    expect(Buffer.from(made).toString('hex')).toBe(cli.subarray(4, -4).toString('hex'))
  })

  it('leave the balance that is written, the contract’s own, in the footprint', () => {
    const cli = Buffer.from(CLI_ENVELOPE, 'base64')
    const plain = new Transaction(toPlain(cli, CLI_RECIPIENT).toString('base64'), Networks.TESTNET)
    expect(times(Buffer.from(plain.toEnvelope().toXDR()), plainIn(CLI_RECIPIENT))).toBe(3)
    expect(times(Buffer.from(withMuxedRecipient(plain, CLI_RECIPIENT)), plainIn(CLI_RECIPIENT))).toBe(1)
  })

  it('are refused for a transaction that pays another contract, or is not authorized', () => {
    const cli = Buffer.from(CLI_ENVELOPE, 'base64')
    const plain = new Transaction(toPlain(cli, CLI_RECIPIENT).toString('base64'), Networks.TESTNET)
    expect(() => withMuxedRecipient(plain, W)).toThrow(/does not pay/)
    expect(() => withMuxedRecipient(plain, WALLET)).toThrow(/Not a muxed/)
    const envelope = plain.toEnvelope()
    envelope.v1().tx().operations()[0].body().invokeHostFunctionOp().auth([])
    expect(() => withMuxedRecipient(new Transaction(envelope, Networks.TESTNET), CLI_RECIPIENT)).toThrow(/does not pay/)
  })

  it('are hashed and signed as the Stellar SDK does, for testnet', () => {
    const key = Keypair.random()
    const tx = new TransactionBuilder(new Account(key.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(new Contract(XLM.contract).call('decimals'))
      .setTimeout(60)
      .build()
    const mine = signedFor('testnet', new Uint8Array(tx.toEnvelope().v1().tx().toXDR()), key)
    tx.sign(key)
    expect(mine).toEqual({ network: 'testnet', hash: tx.hash().toString('hex'), envelope: tx.toXDR() })
  })
})

// ── What it offers ─────────────────────────────────────────────────────────

const net = {
  passphrase: Networks.TESTNET as string,
  price: '4.0000000' as string | null,
  path: [] as unknown[],
  friendbot: 200,
  /** Looks for the account before it is there. */
  notYet: 0,
  sent: ['PENDING'] as string[],
  looked: ['NOT_FOUND', 'SUCCESS'] as string[],
  simulations: [] as string[],
  asked: [] as string[],
  transactions: [] as Buffer[],
}

async function network(url: string, init: { body?: string; signal?: AbortSignal } = {}) {
  if (init.signal?.aborted) throw new DOMException('stopped', 'AbortError')
  const at = new URL(url)
  if (at.origin === new URL(NETWORKS.testnet.friendbotUrl!).origin) {
    net.asked.push('friendbot')
    return json({}, net.friendbot)
  }
  if (at.origin === new URL(NETWORKS.testnet.horizonUrl).origin) {
    net.asked.push('exchange')
    return json({ _embedded: { records: net.price === null ? [] : [{ source_amount: net.price, path: net.path }] } })
  }
  expect(at.origin).toBe(new URL(NETWORKS.testnet.rpcUrl).origin)
  const { method, params } = JSON.parse(init.body!)
  net.asked.push(method)
  if (method === 'getNetwork') return json({ result: { passphrase: net.passphrase } })
  if (method === 'getLedgerEntries') {
    if (net.notYet-- > 0) return json({ result: { entries: [] } })
    return json({ result: { entries: [{ xdr: accountEntry(params.keys[0]) }] } })
  }
  if (method === 'simulateTransaction') {
    const error = net.simulations.shift()
    return json({ result: error ? { error, latestLedger: 100, events: [] } : simulateTransfer(params.transaction) })
  }
  if (method === 'sendTransaction') {
    net.transactions.push(Buffer.from(params.transaction, 'base64'))
    const status = net.sent.length > 1 ? net.sent.shift() : net.sent[0]
    if (status === 'lost') throw new TypeError('Failed to fetch')
    return json({ result: { status } })
  }
  if (method === 'getTransaction') return json({ result: { status: net.looked.length > 1 ? net.looked.shift() : net.looked[0] } })
  throw new Error(`Not asked for here: ${method}`)
}

let now = 1_797_000_000_000
beforeEach(() => {
  Object.assign(net, {
    passphrase: Networks.TESTNET, price: '4.0000000', path: [], friendbot: 200, notYet: 0,
    sent: ['PENDING'], looked: ['NOT_FOUND', 'SUCCESS'], simulations: [], asked: [], transactions: [],
  })
  global.fetch = network as unknown as typeof fetch
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void, ms: number) => {
    if (ms >= 15_000) return 0
    now += ms
    void Promise.resolve().then(run)
    return 0
  }) as never)
})
afterEach(() => jest.restoreAllMocks())

describe('what a test account can pay', () => {
  const offer = (asset: 'XLM' | 'USDC' | 'EURC' | null, amount: bigint | null = null, passphrase: string = Networks.TESTNET) =>
    testMoneyFor(passphrase, { asset, amount })

  it('is what was asked in XLM, or a little XLM when any asset will do', async () => {
    expect(await offer('XLM', 7n)).toEqual({ asset: 'XLM', amount: 7n })
    expect(await offer(null)).toEqual({ asset: 'XLM', amount: 100_000_000n })
    expect(await offer('XLM')).toEqual({ asset: 'XLM', amount: 100_000_000n })
    expect(await offer('XLM', 90_000_000_001n)).toBeNull()
    expect(net.asked).toEqual([])
  })

  it('is USDC while the test exchange sells enough of it', async () => {
    expect(await offer('USDC', 125_000_000n)).toEqual({ asset: 'USDC', amount: 125_000_000n })
    expect(await offer('USDC')).toEqual({ asset: 'USDC', amount: 50_000_000n })
    net.price = '8999.0000000'
    expect(await offer('USDC', 125_000_000n)).toBeNull()
    net.price = null
    expect(await offer('USDC', 125_000_000n)).toBeNull()
    Object.assign(net, { price: '4.0000000', path: [{ asset_code: 'OTHER' }] })
    expect(await offer('USDC', 125_000_000n)).toBeNull()
  })

  it('is never EURC, and nothing at all on mainnet', async () => {
    expect(await offer('EURC', 1n)).toBeNull()
    for (const asset of ['XLM', 'USDC', null] as const) expect(await offer(asset, null, Networks.PUBLIC)).toBeNull()
    expect(net.asked).toEqual([])
  })
})

// ── The payment ────────────────────────────────────────────────────────────

describe('paying with test money', () => {
  const pay = (options = {}, money: { asset: 'XLM' | 'USDC' | 'EURC'; amount: bigint } = { asset: 'XLM', amount: 123_456_789n }) =>
    payWithTestMoney(Networks.TESTNET, W, money, options)

  it('sends one token transfer to the W address, from a new account, with room in its fee', async () => {
    net.notYet = 2
    const steps: TestPayStep[] = []
    const paid = await pay({ onStep: (step: TestPayStep) => steps.push(step) })
    expect(steps).toEqual(['account', 'paying'])
    expect(net.asked[0]).toBe('getNetwork')
    expect(net.transactions).toHaveLength(1)

    const [bytes] = net.transactions
    expect(times(bytes, muxedIn(W))).toBe(2)
    expect(times(bytes, plainIn(W))).toBe(1)
    const { digest, tx } = readSent(bytes, W, paid.from)
    expect(paid).toEqual({ asset: 'XLM', amount: 123_456_789n, hash: digest, from: paid.from })
    expect(tx).toMatchObject({ source: paid.from, sequence: '42' })
    const call = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract()
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(XLM.contract)
    expect(call.functionName().toString()).toBe('transfer')
    expect(call.args().map(scValToNative)).toEqual([paid.from, WALLET, 123_456_789n])

    const data = tx.toEnvelope().v1().tx().ext().sorobanData()
    expect(data.resources().instructions()).toBeGreaterThanOrEqual(250_000)
    expect(data.resources().writeBytes()).toBeGreaterThan(368 + 100)
    expect(Number(data.resourceFee().toString())).toBeGreaterThan(15_000)
    expect(Number(tx.fee)).toBeGreaterThan(Number(data.resourceFee().toString()))
  })

  describe('to an M address', () => {
    const owner = Keypair.random().publicKey()
    const M = encodeSpendingAddress(owner, 2n ** 64n - 1n)
    const usdc = new Asset('USDC', USDC.event.split(':')[1])
    const toM = (money: { asset: 'XLM' | 'USDC'; amount: bigint }, options = {}) => payWithTestMoney(Networks.TESTNET, M, money, options)
    const holdsUsdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: usdc.getIssuer(), balance: '0.0000000', limit: '1000.0000000', is_authorized: true }
    beforeEach(() => mockPayee.mockReset().mockResolvedValue({ is: 'there', account: owner, balances: [holdsUsdc] }))

    it('makes one classic payment with the number in it, in XLM and in the USDC it bought', async () => {
      const steps: TestPayStep[] = []
      const paid = await toM({ asset: 'USDC', amount: 125_000_000n }, { onStep: (step: TestPayStep) => steps.push(step) })
      expect(steps).toEqual(['account', 'buying', 'paying'])
      const tx = new Transaction(net.transactions[1].toString('base64'), Networks.TESTNET)
      expect(paid).toEqual({ asset: 'USDC', amount: 125_000_000n, hash: tx.hash().toString('hex'), from: paid.from })
      expect(tx).toMatchObject({ source: paid.from, sequence: '43', operations: [{ type: 'payment', destination: M, amount: '12.5000000', asset: usdc }] })
      expect(Keypair.fromPublicKey(paid.from).verify(tx.hash(), tx.signatures[0].signature())).toBe(true)
      const to = tx.toEnvelope().v1().tx().operations()[0].body().paymentOp().destination().med25519()
      expect([to.id().toString(), StrKey.encodeEd25519PublicKey(to.ed25519())]).toEqual(['18446744073709551615', owner])

      net.transactions = []
      await toM({ asset: 'XLM', amount: 123_456_789n })
      expect(new Transaction(net.transactions[0].toString('base64'), Networks.TESTNET).operations).toMatchObject([{ type: 'payment', destination: M, amount: '12.3456789', asset: Asset.native() }])
      expect(net.asked).not.toContain('simulateTransaction')
    })

    it('asks for no money when the account cannot take it, or nobody says whether it can', async () => {
      mockPayee.mockResolvedValue({ is: 'missing' })
      await expect(toM({ asset: 'XLM', amount: 1n })).rejects.toThrow(/not on the test network yet.* Nothing was paid\./)
      mockPayee.mockResolvedValue({ is: 'there', account: owner, balances: [] })
      await expect(toM({ asset: 'USDC', amount: 1n })).rejects.toThrow(/cannot hold USDC yet/)
      mockPayee.mockResolvedValue({ is: 'unknown' })
      await expect(toM({ asset: 'XLM', amount: 1n })).rejects.toThrow(/did not answer\. Nothing was paid/)
      expect(net.asked).toEqual(['getNetwork', 'getNetwork', 'getNetwork'])
      expect(net.transactions).toEqual([])
    })
  })

  it('makes a new key each time', async () => {
    expect((await pay()).from).not.toBe((await pay()).from)
  })

  it('buys test USDC first, for no more than a tenth above its price', async () => {
    const steps: TestPayStep[] = []
    const paid = await pay({ onStep: (step: TestPayStep) => steps.push(step) }, { asset: 'USDC', amount: 125_000_000n })
    expect(steps).toEqual(['account', 'buying', 'paying'])
    expect(net.transactions).toHaveLength(2)
    const bought = new Transaction(net.transactions[0].toString('base64'), Networks.TESTNET)
    const usdc = new Asset('USDC', USDC.event.split(':')[1])
    expect(bought.sequence).toBe('42')
    expect(bought.operations).toMatchObject([
      { type: 'changeTrust', line: usdc },
      { type: 'pathPaymentStrictReceive', destAsset: usdc, destAmount: '12.5000000', sendMax: '4.4000000', destination: paid.from, path: [] },
    ])
    const { tx } = readSent(net.transactions[1], W, paid.from)
    expect(tx.sequence).toBe('43')
    const call = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract()
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(USDC.contract)
  })

  it('does nothing at all for any network but testnet', async () => {
    for (const passphrase of [Networks.PUBLIC, Networks.FUTURENET, '']) {
      await expect(payWithTestMoney(passphrase, W, { asset: 'XLM', amount: 1n })).rejects.toThrow(/test network alone/)
    }
    expect(net.asked).toEqual([])
    // Nor when the RPC turns out to be another network's.
    net.passphrase = Networks.PUBLIC
    await expect(pay()).rejects.toThrow(/test network alone/)
    expect(net.asked).toEqual(['getNetwork'])
  })

  it('refuses an address, an asset or an amount that it cannot pay before it asks for money', async () => {
    await expect(payWithTestMoney(Networks.TESTNET, WALLET, { asset: 'XLM', amount: 1n })).rejects.toThrow(/address/)
    await expect(pay({}, { asset: 'EURC', amount: 1n })).rejects.toThrow(/cannot pay/)
    await expect(pay({}, { asset: 'XLM', amount: 0n })).rejects.toThrow(/cannot pay/)
    expect(net.asked).toEqual([])
  })

  it('says so when Friendbot gives nothing', async () => {
    net.friendbot = 429
    await expect(pay()).rejects.toThrow(/gave no test money.*Nothing was paid/)
    expect(net.transactions).toEqual([])
  })

  it('waits for a node that does not know the money yet, and not for ever', async () => {
    net.simulations = ['balance is not sufficient']
    expect(await pay()).toMatchObject({ asset: 'XLM' })
    net.simulations = Array(9).fill('no')
    await expect(pay()).rejects.toThrow(/did not take this payment/)
  })

  it('sends again when the node is busy', async () => {
    net.sent = ['TRY_AGAIN_LATER', 'PENDING']
    await pay()
    expect(net.transactions).toHaveLength(2)
    expect(net.transactions[0].equals(net.transactions[1])).toBe(true)
  })

  it('says that nothing was paid when the network refused it', async () => {
    net.looked = ['FAILED']
    await expect(pay()).rejects.toThrow(/refused this payment. Nothing was paid/)
    Object.assign(net, { sent: ['ERROR'], looked: ['NOT_FOUND'] })
    await expect(pay()).rejects.toThrow(/refused this payment. Nothing was paid/)
  })

  it('looks a payment up before it calls it refused: a lost answer may have been a yes', async () => {
    Object.assign(net, { sent: ['lost', 'ERROR'], looked: ['NOT_FOUND', 'SUCCESS'] })
    expect(await pay()).toMatchObject({ asset: 'XLM' })
  })

  it('looks as long for it as the rest of the wallet does', async () => {
    Object.assign(net, { sent: ['ERROR'], looked: [...Array(SEQUENCE_USED_POLLS - 1).fill('NOT_FOUND'), 'SUCCESS'] })
    expect(await pay()).toMatchObject({ asset: 'XLM' })
  })

  it('never says that nothing was paid when that is not known', async () => {
    Object.assign(net, { sent: ['lost'], looked: ['NOT_FOUND'] })
    await expect(pay()).rejects.toBeInstanceOf(UnconfirmedTransactionError)
    Object.assign(net, { sent: ['PENDING'], looked: ['NOT_FOUND'] })
    const failure = await pay().catch((error) => error)
    expect(failure).toBeInstanceOf(UnconfirmedTransactionError)
    expect(failure.hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('never gives the hash of the purchase for the payment’s', async () => {
    Object.assign(net, { sent: ['lost'], looked: ['NOT_FOUND'] })
    const failure = await pay({}, { asset: 'USDC', amount: 50_000_000n }).catch((error) => error)
    expect(net.transactions.length).toBeGreaterThan(0)
    expect(failure).not.toBeInstanceOf(UnconfirmedTransactionError)
    expect(failure).toMatchObject({ name: 'Error', message: expect.stringMatching(/did not say.*Nothing was paid/) })
  })

  it('is stopped, and not in doubt, when it is told to stop while it buys', async () => {
    const stop = new AbortController()
    const real = global.fetch
    global.fetch = (async (url: string, init: { body?: string }) => {
      if (init?.body?.includes('sendTransaction')) stop.abort()
      return real(url, init as never)
    }) as unknown as typeof fetch
    await expect(pay({ signal: stop.signal }, { asset: 'USDC', amount: 50_000_000n })).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('sends nothing once it is told to stop', async () => {
    const stop = new AbortController()
    await expect(pay({ signal: stop.signal, onStep: (step: TestPayStep) => step === 'paying' && stop.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    expect(net.transactions).toEqual([])
    await expect(pay({ signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })
})
