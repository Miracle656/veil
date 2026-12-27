/**
 * Paying a deposit address (W…) with real money (lib/muxedPayment.ts on mainnet):
 * the exact bytes that are signed, and all that must stop it before that. Testnet
 * is in muxedPayment.test.ts. Nothing here reaches a network.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

// The kind on a wallet's contract is closed on mainnet behind one line, which is open here to keep it tested.
const mockKind = { open: true, deposits: true }
jest.mock('../depositsOpen', () => {
  const real = jest.requireActual('../depositsOpen')
  return { ...real, get DEPOSITS_ON_MAINNET() { return mockKind.deposits }, get CONTRACT_ADDRESSES_ON_MAINNET() { return mockKind.open } }
})

import { Account, Address, Asset, Keypair, Memo, Networks, Operation, StrKey, Transaction, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

import { depositAssets } from '../depositAddresses'
import { DEPOSIT_NETWORKS } from '../depositNetworks'
import { CANNOT_PAY } from '../depositPayee'
import { forgetDepositsPaid, inDoubt, rememberPaid, settlePaid } from '../depositsPaid'
import { CONTRACT_KIND_CLOSED, DEPOSITS_CLOSED } from '../depositToPay'
import { checkBytes, payDepositAddress, plainPayment, signPayment, type DepositPayment } from '../muxedPayment'
import { NETWORKS } from '../network'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import { mainnetAnswer, mainnetAsItIs, type Mainnet } from './fixtures/mainnetPayment'
import { muxedIn, plainIn, readSent, simulateTransfer, times } from './fixtures/testnetPayment'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7))
const W = encodeMuxedContract(WALLET, 5620533065461950526n)
const key = Keypair.random()
const onSending = jest.fn()
const MAINNET_RPC = 'https://mainnet-rpc.test'
const mainnetRpc = NETWORKS.mainnet.rpcUrl

let net: Mainnet
let now = 1_798_000_000_000
beforeEach(() => {
  net = mainnetAsItIs()
  NETWORKS.mainnet.rpcUrl = MAINNET_RPC
  localStorage.clear()
  onSending.mockReset()
  global.fetch = (async (url: string, { body }: { body: string }) => {
    const answer = mainnetAnswer(net, url, body, WALLET)
    if (!answer) throw new Error(`Not asked for here: ${body}`)
    return answer
  }) as unknown as typeof fetch
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void, ms: number) => {
    if (ms >= 15_000) return 0
    now += ms
    void Promise.resolve().then(run)
    return 0
  }) as never)
})
afterEach(() => {
  NETWORKS.mainnet.rpcUrl = mainnetRpc
  jest.restoreAllMocks()
})

const pay = (how: Partial<DepositPayment> = {}) =>
  payDepositAddress({ network: 'mainnet', address: W, key, asset: 'USDC', amount: 12_345_678n, known: [], onSending, ...how })
/** Refused with words, and nothing was signed for sending, sent or noted as sent. */
async function refuses(how: Partial<DepositPayment>, why: RegExp | string) {
  await expect(pay(how)).rejects.toThrow(why)
  expect(net.transactions).toEqual([])
  expect(onSending).not.toHaveBeenCalled()
  expect(inDoubt(W, 'mainnet')).toBeNull()
}

describe('a payment on mainnet', () => {
  it('to a wallet’s contract is not made while that kind is closed there', async () => {
    mockKind.open = false
    try { await refuses({}, CONTRACT_KIND_CLOSED) } finally { mockKind.open = true }
  })

  it.each(depositAssets('mainnet').map(({ code, contract }) => [code, contract] as const))('in %s is one transfer of exactly that, with its number, signed for mainnet alone', async (asset, contract) => {
    const hash = await pay({ asset })
    expect(net.transactions).toHaveLength(1)
    const [bytes] = net.transactions
    // Its signature is checked here over mainnet's passphrase, and cannot count on testnet.
    const { digest, tx } = readSent(bytes, W, key.publicKey(), Networks.PUBLIC)
    expect(() => readSent(bytes, W, key.publicKey(), Networks.TESTNET)).toThrow()
    expect(hash).toBe(digest)
    expect(onSending.mock.calls).toEqual([[digest]])
    expect(times(bytes, muxedIn(W))).toBe(2)
    expect(times(bytes, plainIn(W))).toBe(1)

    // By hand, from the parts: the same transaction made of nothing but what was asked for.
    const call = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract()
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(contract)
    expect(call.functionName().toString()).toBe('transfer')
    expect(call.args().map(scValToNative)).toEqual([key.publicKey(), WALLET, 12_345_678n])
    expect(tx).toMatchObject({ source: key.publicKey(), sequence: '42', memo: Memo.none() })
    expect(tx.operations).toHaveLength(1)
    expect(tx.timeBounds).toMatchObject({ minTime: '0' })
    expect(Number(tx.timeBounds!.maxTime)).toBeLessThanOrEqual(now / 1000 + 90)
  })

  it('goes by mainnet’s own assets, which are others than testnet’s, and asks mainnet’s RPC alone', async () => {
    await pay()
    expect([...net.urls]).toEqual([MAINNET_RPC])
    const contracts = (on: 'testnet' | 'mainnet') => depositAssets(on).map(({ contract }) => contract)
    expect(contracts('mainnet').filter((one) => contracts('testnet').includes(one))).toEqual([])
    expect(depositAssets('mainnet')[1].contract).toBe(new Asset('USDC', depositAssets('mainnet')[1].event.split(':')[1]).contractId(Networks.PUBLIC))
  })

  // Breaks: 10 test XLM of room, or testnet's bid, is signed for with real money.
  it('signs for the fee that was asked and a quarter, and bids what the wallet always does', async () => {
    await pay()
    const { tx } = readSent(net.transactions[0], W, key.publicKey(), Networks.PUBLIC)
    const forStorage = Number(tx.toEnvelope().v1().tx().ext().sorobanData().resourceFee().toString())
    expect(forStorage).toBe(443_084 + 110_771 + 100_000)
    expect(Number(tx.fee) - forStorage).toBe(100_000)
  })

  // Breaks: the form is content, asks for the passkey, and then the payment is refused for a little XLM.
  it('signs for no more than Send keeps free, also for a first payment while the ledgers are full', async () => {
    net.p99 = '500000'
    await pay()
    const { tx } = readSent(net.transactions[0], W, key.publicKey(), Networks.PUBLIC)
    expect(Number(tx.fee)).toBeGreaterThan(1_600_000)
    expect(Number(tx.fee)).toBeLessThan(DEPOSIT_NETWORKS.mainnet.room * 10_000_000)
  })

  it.each([
    ['nobody else bids much', '200', 100_000],
    ['the ledgers are full', '300000', 600_000],
    ['somebody bids without end', '99999999999', 1_000_000],
    ['the network does not say', null, 100_000],
    ['the network says nonsense', 'lots', 100_000],
  ])('bids within its limits when %s', async (_, p99, bid) => {
    net.p99 = p99
    await pay()
    const { tx } = readSent(net.transactions[0], W, key.publicKey(), Networks.PUBLIC)
    expect(Number(tx.fee) - Number(tx.toEnvelope().v1().tx().ext().sorobanData().resourceFee().toString())).toBe(bid)
  })
})

describe('who can pay there at all', () => {
  it('is nobody while deposit addresses are closed there, and then nothing is even asked', async () => {
    mockKind.deposits = false
    try { await refuses({}, DEPOSITS_CLOSED) } finally { mockKind.deposits = true }
    expect(net.asked).toEqual([])
  })

  it('is nobody when the RPC turns out to be another network’s', async () => {
    net.passphrase = Networks.TESTNET
    await refuses({}, /another network than this payment is for. Nothing was paid/)
    expect(net.asked).not.toContain('simulateTransaction')
  })

  it('is nobody when this site was built with another passphrase for it', async () => {
    const real = NETWORKS.mainnet.networkPassphrase
    NETWORKS.mainnet.networkPassphrase = Networks.TESTNET
    try {
      await refuses({}, /another network than this payment is for. Nothing was paid/)
    } finally {
      NETWORKS.mainnet.networkPassphrase = real
    }
  })

  // Breaks: another tab moves the wallet to testnet in between, and the payment follows it there.
  it('stays on the network it began on, whatever is chosen elsewhere meanwhile', async () => {
    const real = global.fetch
    global.fetch = (async (url: string, init: { body: string }) => {
      localStorage.setItem('veil_network', 'testnet')
      return real(url, init as never)
    }) as unknown as typeof fetch
    await pay()
    expect([...net.urls]).toEqual([MAINNET_RPC])
    readSent(net.transactions[0], W, key.publicKey(), Networks.PUBLIC)
  })
})

describe('who is paid', () => {
  it.each([
    ['is not on Stellar', 'nothing', CANNOT_PAY['not-there']],
    ['is not a wallet', 'other code', CANNOT_PAY['not-veil']],
    ['cannot be looked up', 'silent', CANNOT_PAY.unknown],
  ] as const)('is not paid when what is behind the address %s', async (_, payee, why) => {
    net.payee = payee
    await refuses({}, why)
    expect(net.asked).not.toContain('simulateTransaction')
  })

  it('can be a wallet of the Android app', async () => {
    net.payee = 'android'
    await expect(pay()).resolves.toBeTruthy()
  })

  it('is not an address that was damaged, or that is on nobody’s list', async () => {
    await refuses({ address: `${W.slice(0, -1)}${W.endsWith('A') ? 'B' : 'A'}` }, /address is not right/)
    await refuses({ address: encodeMuxedContract(WALLET, 0n) }, /address is not right/)
    await refuses({ address: WALLET }, /address is not right/)
  })
})

describe('how much', () => {
  it.each(['XLM', 'USDC', 'EURC'] as const)('is at most 10 %s at a time', async (asset) => {
    await refuses({ asset, amount: 100_000_001n }, `While this is new on mainnet, Veil pays a deposit address at most 10 ${asset} at a time. Nothing was paid.`)
    expect(net.asked).toEqual([])
    await expect(pay({ asset, amount: 100_000_000n })).resolves.toBeTruthy()
  })

  it.each([
    ['the account is not there', { account: false }, /has no XLM yet, and it needs a little for the fee. Nothing was paid/],
    ['it has too little of the asset', { refusal: 'HostError: Error(Contract, #10) balance is not sufficient' }, /does not have that much USDC to send. Nothing was paid/],
    ['it cannot hold the asset', { refusal: 'HostError: Error(Contract, #13) trustline entry is missing' }, /does not have that much USDC to send. Nothing was paid/],
    // 1 XLM of it is the account's reserve.
    ['it has too little XLM for the fee', { stroops: '10500000' }, /needs about 0.08 XLM free for its fee.*has less XLM than that. Nothing was paid/],
  ])('is nothing when %s, and says what is missing', async (_, how, why) => {
    Object.assign(net, how)
    await refuses({}, why)
  })

  it('leaves the fee its room when it is XLM', async () => {
    net.stroops = String(6 * 10_000_000)
    await refuses({ asset: 'XLM', amount: 50_000_000n }, /So you can send 4.92\d+ XLM at most. Nothing was paid/)
    await expect(pay({ asset: 'XLM', amount: 49_000_000n })).resolves.toBeTruthy()
  })
})

describe('a fee nobody agreed to', () => {
  // With the bid and the margin, 3,840,000 is just under half an XLM and 3,850,000 is over it.
  it.each([['3850000', '0.51'], ['40000000', '4'], ['99999999999', '10000']])('is never signed for: %s stroops asked', async (resourceFee, said) => {
    net.resourceFee = resourceFee
    await refuses({}, `The network asks ${said} XLM for this just now, far more than usual. Nothing was sent. Try again later.`)
  })

  it('and just under the limit it is paid', async () => {
    net.resourceFee = '3840000'
    await expect(pay()).resolves.toBeTruthy()
  })
})

describe('what is signed, when anything on the way was changed', () => {
  const change = (what: (envelope: xdr.SorobanAuthorizationEntry) => xdr.SorobanAuthorizationEntry[]): NonNullable<Mainnet['spoil']> => (found) => ({
    ...found,
    results: [{ ...found.results[0], auth: what(xdr.SorobanAuthorizationEntry.fromXDR(found.results[0].auth[0], 'base64')).map((one) => one.toXDR('base64')) }],
  })
  /** The same agreement, to pay somebody else. */
  const elsewhere = (auth: xdr.SorobanAuthorizationEntry) => {
    const other = xdr.SorobanAuthorizationEntry.fromXDR(auth.toXDR())
    callOf(other).args()[1] = new Address(key.publicKey()).toScVal()
    return other
  }
  const callOf = (auth: xdr.SorobanAuthorizationEntry) => auth.rootInvocation().function().contractFn()

  // Breaks: the payer agrees to more than the one transfer that was on the screen.
  it.each<[string, NonNullable<Mainnet['spoil']>]>([
    ['agrees to the same thing twice', change((auth) => [auth, auth])],
    ['agrees to a second thing', change((auth) => [auth, elsewhere(auth)])],
    ['agrees to nothing', change(() => [])],
    ['agrees to another amount', change((auth) => { callOf(auth).args()[2] = nativeToScVal(12_345_679n, { type: 'i128' }); return [auth] })],
    ['agrees to another token', change((auth) => { callOf(auth).contractAddress(new Address(depositAssets('mainnet')[2].contract).toScAddress()); return [auth] })],
    ['agrees to something under it', change((auth) => { auth.rootInvocation().subInvocations([elsewhere(auth).rootInvocation()]); return [auth] })],
  ])('is not signed when it %s', async (_, spoil) => {
    net.spoil = spoil
    await expect(pay()).rejects.toThrow(/not signed|does not pay that address once/)
    expect(net.transactions).toEqual([])
    expect(onSending).not.toHaveBeenCalled()
  })

  const asked = { address: W, asset: 'USDC' as const, amount: 5_000_000n, key, sequence: '42' }
  const rawOf = (over: Partial<typeof asked> = {}, from = key.publicKey()) => {
    const { asset, amount, address } = { ...asked, ...over }
    return plainPayment('mainnet', new Account(from, '41'), address, { asset, amount })
  }
  const sign = (raw: Transaction, on: 'testnet' | 'mainnet' = 'mainnet') =>
    signPayment(on, raw, rpc.parseRawSimulation(simulateTransfer(raw.toXDR()) as never) as rpc.Api.SimulateTransactionSuccessResponse, asked)

  it('is signed when it is what was asked', () => {
    expect(sign(rawOf())).toMatchObject({ network: 'mainnet', hash: expect.stringMatching(/^[0-9a-f]{64}$/) })
  })

  it.each<[string, () => Transaction]>([
    ['off by one digit', () => rawOf({ amount: 5_000_001n })],
    ['in another asset', () => rawOf({ asset: 'EURC' as never })],
    ['to another wallet', () => rawOf({ address: encodeMuxedContract(StrKey.encodeContract(Buffer.alloc(32, 8)), 5620533065461950526n) })],
    ['from another account', () => rawOf({}, Keypair.random().publicKey())],
    ['with another sequence number', () => plainPayment('mainnet', new Account(key.publicKey(), '42'), W, asked)],
  ])('is not signed when it is %s', (_, raw) => {
    expect(() => sign(raw())).toThrow(/not signed|does not pay that address once/)
  })

  it('is not signed with a second operation, a memo, or no end to its time', () => {
    const [op] = rawOf().toEnvelope().v1().tx().operations()
    const base = () => new TransactionBuilder(new Account(key.publicKey(), '41'), { fee: '100', networkPassphrase: Networks.PUBLIC }).addOperation(op)
    expect(() => sign(base().setTimeout(90).build())).not.toThrow()
    expect(() => sign(base().addMemo(Memo.text('hello')).setTimeout(90).build())).toThrow(/not signed/)
    expect(() => sign(base().setTimeout(0).build())).toThrow(/not signed/)
    expect(() => sign(base().addOperation(Operation.bumpSequence({ bumpTo: '99' })).setTimeout(90).build())).toThrow()
  })

  // Breaks: the money comes in without a name, or under another one, or is taken from somebody else.
  it('is read again as it will be signed: the number in both places, the payer, the fee and the time', () => {
    const { envelope, plain } = sign(rawOf())
    const bytes = Buffer.from(envelope, 'base64').subarray(4, -72 - 4)
    const until = plain.timeBounds!.maxTime
    const fee = Number(plain.fee)
    const check = (made: Buffer, more: Partial<typeof asked> = {}, thisFee = fee, thisUntil = until) => () => checkBytes('mainnet', made, { ...asked, ...more }, thisFee, thisUntil)
    expect(check(bytes)).not.toThrow()
    const hex = bytes.toString('hex')
    const [withId, without] = [muxedIn(W), plainIn(W)].map((part) => part.toString('hex'))
    const other = muxedIn(encodeMuxedContract(WALLET, 5n)).toString('hex')
    const last = hex.lastIndexOf(withId)
    for (const made of [
      hex.replace(withId, without),
      hex.slice(0, last) + without + hex.slice(last + withId.length),
      hex.replaceAll(withId, without),
      hex.replaceAll(withId, other),
      hex.replace(withId, other),
      // The spending account of somebody else in the call, and in what is agreed to.
      hex.replaceAll(`0000001200000000${'00000000'}${key.rawPublicKey().toString('hex')}`, `0000001200000000${'00000000'}${Keypair.random().rawPublicKey().toString('hex')}`),
    ]) {
      expect(made).not.toBe(hex)
      expect(check(Buffer.from(made, 'hex'))).toThrow(/not signed/)
    }
    expect(check(bytes, {}, fee + 1)).toThrow(/not signed/)
    expect(check(bytes, {}, fee, String(Number(until) + 1))).toThrow(/not signed/)
    expect(check(bytes, { address: encodeMuxedContract(WALLET, 5n) })).toThrow(/not signed/)
  })

  // Breaks: a payment that was put together on one network is signed for the other.
  it('is not signed for another network than it was made for', () => {
    expect(() => sign(rawOf(), 'testnet')).toThrow(/another network/)
    const onTestnet = plainPayment('testnet', new Account(key.publicKey(), '41'), W, asked)
    expect(() => sign(onTestnet)).toThrow(/another network/)
  })
})

describe('an answer that is not one', () => {
  it.each<[string, Record<string, unknown>]>([
    ['which network it is', { getNetwork: null }],
    ['what the account has', { getLedgerEntries: null }],
    ['the simulation, with nothing', { simulateTransaction: null }],
    ['the simulation, with no result in it', { simulateTransaction: { latestLedger: 100 } }],
    ['the simulation, with something else', { simulateTransaction: { minResourceFee: '1', transactionData: 'AAAA', results: 'no' } }],
  ])('to %s counts as none, in words', async (_, broken) => {
    net.broken = broken
    await refuses({}, /Stellar did not answer. Nothing was paid. Try again in a moment.|could not look up the wallet/)
  })

  it('with more work than a transaction can hold is refused in words', async () => {
    net.spoil = (found) => {
      const data = xdr.SorobanTransactionData.fromXDR(found.transactionData, 'base64')
      data.resources().instructions(4_294_967_295)
      return { ...found, transactionData: data.toXDR('base64') }
    }
    await refuses({}, 'Stellar is too busy for this just now. Nothing was paid. Try again later.')
  })
})

describe('never twice', () => {
  const UNHEARD: [string, Mainnet['firstSends']][] = [
    ['the browser heard nothing of a first try', ['lost', 'refused']],
    ['the site’s proxy heard nothing of one', ['lost before']],
  ]
  // Breaks: the first try was taken and its answer lost, the second is refused, Veil says that nothing was sent, and it is paid again.
  it.each(UNHEARD)('is waited for when a try was refused and %s', async (_, firstSends) => {
    Object.assign(net, { firstSends: [...firstSends], lateBy: 20 })
    const hash = await pay()
    expect(onSending.mock.calls).toEqual([[hash]])
    expect(inDoubt(W, 'mainnet')).toBeNull()
  })

  it.each(UNHEARD)('is in doubt when a try was refused, %s, and no ledger says what became of it', async (_, firstSends) => {
    Object.assign(net, { firstSends: [...firstSends], looked: { status: 'NOT_FOUND' } })
    await expect(pay()).rejects.toBeInstanceOf(UnconfirmedTransactionError)
    expect(inDoubt(W, 'mainnet')).not.toBeNull()
  })

  // Breaks: an answer with nothing in it is taken for a refusal, though the payment may be on its way.
  it('is in doubt when the answer to sending it is empty', async () => {
    Object.assign(net, { broken: { sendTransaction: null }, looked: { status: 'NOT_FOUND' } })
    await expect(pay()).rejects.toBeInstanceOf(UnconfirmedTransactionError)
    expect(inDoubt(W, 'mainnet')).not.toBeNull()
  })

  it('is known not to be there within seconds when the only try was refused', async () => {
    Object.assign(net, { firstSends: ['refused'], looked: { status: 'NOT_FOUND' } })
    const before = now
    await expect(pay()).rejects.toThrow(/Nothing was sent/)
    expect(now - before).toBeLessThan(15_000)
    expect(inDoubt(W, 'mainnet')).toBeNull()
  })

  it('is in doubt when the answer is lost, and stands in the way of the next', async () => {
    Object.assign(net, { sent: 'lost', looked: { status: 'NOT_FOUND' } })
    await expect(pay()).rejects.toBeInstanceOf(UnconfirmedTransactionError)
    expect(new Set(net.transactions.map(String)).size).toBe(1)
    expect(inDoubt(W, 'mainnet')).toMatchObject({ network: 'mainnet', asset: 'USDC', amount: 12_345_678n })
    const before = net.transactions.length
    await expect(pay()).rejects.toThrow(/not confirmed yet. Nothing more was paid/)
    expect(net.transactions).toHaveLength(before)
    forgetDepositsPaid()
  })

  // Breaks: the same payment stands on the review in two tabs. The second is approved while the first is on its way, that one lands, and both are paid.
  it.each(['sent', 'landed'] as const)('is not sent when another tab’s payment to the address was %s since it was approved', async (is) => {
    const hash = 'ab'.repeat(32)
    const real = global.fetch
    global.fetch = (async (url: string, init: { body: string }) => {
      if (init.body.includes('simulateTransaction')) {
        rememberPaid({ network: 'mainnet', address: W, asset: 'USDC', amount: 12_345_678n, hash, until: now / 1000 + 60 })
        if (is === 'landed') settlePaid(hash, is)
      }
      return real(url, init as never)
    }) as unknown as typeof fetch
    await expect(pay()).rejects.toThrow(is === 'sent' ? /not confirmed yet. Nothing more was paid/ : /went through while you approved this one. Nothing more was paid/)
    expect(net.transactions).toEqual([])
    expect(onSending).not.toHaveBeenCalled()
  })

  it('is sent once more when the person knew of the one before, or that one never went through', async () => {
    const [knew, gone] = ['ab', 'cd'].map((byte) => byte.repeat(32))
    for (const hash of [knew, gone]) rememberPaid({ network: 'mainnet', address: W, asset: 'USDC', amount: 12_345_678n, hash, until: now / 1000 + 60 })
    settlePaid(knew, 'landed')
    settlePaid(gone, 'gone')
    await expect(pay({ known: [knew] })).resolves.toBeTruthy()
  })

  it('says so by mainnet’s name when its time ran out', async () => {
    Object.assign(net, { sent: 'lost', looked: { status: 'NOT_FOUND', latestLedgerCloseTime: String(Math.ceil(now / 1000) + 3_600) } })
    await expect(pay()).rejects.toThrow('Stellar did not take this payment in time, and it can no longer go through. Nothing was paid. Try again.')
    expect(inDoubt(W, 'mainnet')).toBeNull()
  })
})
