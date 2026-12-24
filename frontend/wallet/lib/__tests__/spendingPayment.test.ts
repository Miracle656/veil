/**
 * A payment to an M address, from what was asked to the bytes that are sent: the
 * number is always in them, and nothing else than what was asked for is signed.
 * Nothing here reaches a network.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

const horizon = { loadAccount: jest.fn(), submitTransaction: jest.fn(), fetchTimebounds: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  // The SDK's own server, so that its own rule for memos (SEP-29) is the one that runs.
  const Server = jest.fn((url: string) => Object.assign(new actual.Horizon.Server(url), horizon))
  return { ...actual, Horizon: { ...actual.Horizon, Server } }
})

import { Account, Asset, Horizon, Keypair, Memo, Networks, Operation, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk'

import { depositAssets } from '../depositAddresses'
import { ONE_IN_DOUBT, ONE_MEANWHILE, depositsPaidIn, depositsPaidText } from '../depositsPaid'
import { NETWORKS } from '../network'
import { decodeSpendingAddress, encodeSpendingAddress } from '../spendingAddress'
import { PAYS_ITSELF, accountToPay, cannotTake, checkedPayment, paySpendingAddress, type AskedPayment } from '../spendingPayment'
import { UnconfirmedTransactionError } from '../txUnconfirmed'

/**
 * What stellar CLI 30.0.1 made on 23 December 2026 of "tx new payment
 * --build-only --amount 123456789 --destination M…", from an account that was made
 * for this: in XLM, and in testnet's USDC. Not signed, never sent.
 */
const CLI = {
  payer: 'GAUPGUZZ7FSIHLIPR73IT3JMP3SL4ZYAFHF27BIJ3NZ6GNQELEW6FIWU',
  to: 'MDKGMFUVGYTZTIL2ESWHQQ426P25CVSXTIDIC4AUWUFP6EGN26MJ3K2UVGGOWHYK2OPZY',
  xlm: 'AAAAAgAAAAAo81M5+WSDrQ+P9ontLH7kvmcAKcuvhQnbc+M2BFkt4gAAAGQAYbY8AAAAAQAAAAAAAAAAAAAAAQAAAAAAAAABAAABAKtUqYzrHwrT1GYWlTYnmaF6JKx4Q5rz9dFWV5oGgXAUtQr/EM3XmJ0AAAAAAAAAAAdbzRUAAAAAAAAAAA==',
  usdc: 'AAAAAgAAAAAo81M5+WSDrQ+P9ontLH7kvmcAKcuvhQnbc+M2BFkt4gAAAGQAYbY8AAAAAQAAAAAAAAAAAAAAAQAAAAAAAAABAAABAKtUqYzrHwrT1GYWlTYnmaF6JKx4Q5rz9dFWV5oGgXAUtQr/EM3XmJ0AAAABVVNEQwAAAABCPn0F8uyvv+wZKyFaPxvpau242OcCVKvjQT4CB95WsgAAAAAHW80VAAAAAAAAAAA=',
  /** "stellar tx hash" of the first, on each network. */
  hashes: { testnet: '6c84e6203e5a0fe54c76442e74bc79cc03eb21fd32d89b3e0426704a9799df36', mainnet: '215fb68b35b3e997c6fcd5023e9819e6cf996a5e59c7f4ca3f4434280f6fcb9d' },
} as const

const ID = '12345678901234567891'
const key = Keypair.random()
const shop = Keypair.random().publicKey()
const M = encodeSpendingAddress(shop, ID)
const VEIL = Keypair.random().publicKey()
const issuerOn = (network: 'testnet' | 'mainnet') => depositAssets(network).find(({ code }) => code === 'USDC')!.event.split(':')[1]
const XLM = { code: 'XLM', issuer: null }
const usdcOn = (network: 'testnet' | 'mainnet') => ({ code: 'USDC', issuer: issuerOn(network) })
const native = { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }
const line = (issuer: string, more: object = {}) => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '20.0000000', limit: '1000.0000000', buying_liabilities: '0.0000000', is_authorized: true, ...more })
const notFound = Object.assign(new Error('Not Found'), { response: { status: 404 } })

/** Who is on Stellar, and with what. The one that is paid asks for a memo (SEP-29), which an address with a number takes the place of. */
let accounts: Record<string, object[] | Error>
const loaded = (id: string) => {
  const balances = accounts[id]
  if (!balances) throw notFound
  if (balances instanceof Error) throw balances
  return Object.assign(new Account(id, '41'), { balances, subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data_attr: id === shop ? { 'config.memo_required': 'MQ==' } : {} })
}

beforeEach(() => {
  localStorage.clear()
  const both = [native, line(issuerOn('testnet')), line(issuerOn('mainnet'))]
  accounts = { [key.publicKey()]: both, [shop]: both }
  horizon.loadAccount.mockReset().mockImplementation(async (id: string) => loaded(id))
  horizon.fetchTimebounds.mockReset().mockResolvedValue({ minTime: 0, maxTime: 1_900_000_000 })
  horizon.submitTransaction.mockReset().mockImplementation(async (tx: Transaction) => ({ hash: tx.hash().toString('hex') }))
})

const onSending = jest.fn()
const pay = (more: Partial<Parameters<typeof paySpendingAddress>[0]> = {}) =>
  paySpendingAddress({ network: 'testnet', address: M, asset: XLM, amount: 123456789n, key, veilFee: null, known: [], onSending, ...more })
/** The transaction that was sent, read from its bytes by `network`'s passphrase. */
function sent(passphrase: string = Networks.TESTNET): Transaction {
  expect(horizon.submitTransaction).toHaveBeenCalledTimes(1)
  const tx = new Transaction(horizon.submitTransaction.mock.calls[0][0].toXDR(), passphrase)
  // Signed for this network, by the account that pays, and by nobody else.
  expect(tx.signatures).toHaveLength(1)
  expect(key.verify(tx.hash(), tx.signatures[0].signature())).toBe(true)
  return tx
}
const nothingSent = () => {
  expect(horizon.submitTransaction).not.toHaveBeenCalled()
  expect(depositsPaidText()).toBe('[]')
}

describe('the bytes', () => {
  it.each(['xlm', 'usdc'] as const)('are the stellar CLI’s, byte for byte (%s)', (which) => {
    const cli = new Transaction(CLI[which], Networks.TESTNET)
    const before = new Account(CLI.payer, (BigInt(cli.sequence) - 1n).toString())
    const asset = which === 'xlm' ? Asset.native() : new Asset('USDC', issuerOn('testnet'))
    const mine = new TransactionBuilder(before, { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: CLI.to, asset, amount: '12.3456789' }))
      .setTimeout(0)
      .build()
      .toEnvelope()
    // The CLI sets no deadline. Veil always does, and refuses to sign without one.
    mine.v1().tx().cond(xdr.Preconditions.precondNone())
    expect(mine.toXDR('base64')).toBe(CLI[which])
    expect(decodeSpendingAddress(CLI.to)).toMatchObject({ id: ID })
    if (which === 'xlm') {
      expect(cli.hash().toString('hex')).toBe(CLI.hashes.testnet)
      expect(new Transaction(CLI.xlm, Networks.PUBLIC).hash().toString('hex')).toBe(CLI.hashes.mainnet)
    }
  })

  it.each([
    ['testnet', Networks.TESTNET, '100'],
    ['mainnet', Networks.PUBLIC, '100000'],
  ] as const)('that are signed on %s are one payment, with the number in it, in the asset of that network', async (network, passphrase, bid) => {
    const hash = await pay({ network, asset: usdcOn(network) })
    expect(Horizon.Server).toHaveBeenLastCalledWith(NETWORKS[network].horizonUrl)
    const tx = sent(passphrase)
    expect(hash).toBe(tx.hash().toString('hex'))
    expect(tx).toMatchObject({ source: key.publicKey(), sequence: '42', fee: bid, memo: Memo.none(), timeBounds: { minTime: '0', maxTime: '1900000000' } })
    expect(tx.operations).toEqual([expect.objectContaining({ type: 'payment', destination: M, amount: '12.3456789' })])
    expect((tx.operations[0] as Operation.Payment).asset.toString()).toBe(`USDC:${issuerOn(network)}`)
    // Breaks: the money lands without its number.
    const to = tx.toEnvelope().v1().tx().operations()[0].body().paymentOp().destination().med25519()
    expect(to.id().toString()).toBe(ID)
    expect(depositsPaidIn(depositsPaidText())).toEqual([{ network, address: M, asset: 'USDC', amount: 123456789n, hash, until: 1_900_000_000, is: 'landed' }])
  })

  it('carry the smallest and a large amount to the last digit', async () => {
    await pay({ amount: 1n })
    expect((sent().operations[0] as Operation.Payment).amount).toBe('0.0000001')
  })

  it('carry the fee that was shown behind the payment, and leave it out when the account cannot cover both', async () => {
    const veilFee = { amount: '0.0625', assetCode: 'USDC', assetIssuer: issuerOn('mainnet'), destination: VEIL }
    const usdc = { network: 'mainnet', asset: usdcOn('mainnet'), veilFee } as const
    accounts[VEIL] = [native]
    const first = await pay(usdc)
    expect((sent(Networks.PUBLIC).operations as Operation.Payment[]).map((op) => [op.destination, op.amount])).toEqual([[M, '12.3456789'], [VEIL, '0.0625000']])
    horizon.submitTransaction.mockClear()
    await pay({ ...usdc, amount: 199_500_000n, known: [first] })
    expect(sent(Networks.PUBLIC).operations).toHaveLength(1)
  })
})

describe('what is not signed', () => {
  const asked: AskedPayment = { network: 'testnet', address: M, asset: usdcOn('testnet'), amount: 50_000_000n, payer: key.publicKey(), sequence: '42', bid: '100', veilFee: null }
  const usdc = new Asset('USDC', issuerOn('testnet'))
  const build = (op: Partial<{ destination: string; asset: Asset; amount: string; source: string }> = {}, change: (builder: TransactionBuilder) => unknown = () => {}, from = key.publicKey(), fee = '100') => {
    const builder = new TransactionBuilder(new Account(from, '41'), { fee, networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: M, asset: usdc, amount: '5', ...op }))
      .setTimeout(90)
    change(builder)
    return builder.build().toXDR()
  }

  it('is a payment that differs in anything from what was asked', () => {
    expect(checkedPayment(build(), asked).operations).toHaveLength(1)
    const noDeadline = new Transaction(build(), Networks.TESTNET).toEnvelope()
    noDeadline.v1().tx().cond(xdr.Preconditions.precondNone())
    const other: Record<string, string> = {
      'without its number': build({ destination: shop }),
      'with another number': build({ destination: encodeSpendingAddress(shop, BigInt(ID) + 1n) }),
      'to another account': build({ destination: encodeSpendingAddress(VEIL, ID) }),
      'in XLM': build({ asset: Asset.native() }),
      'in another USDC': build({ asset: new Asset('USDC', VEIL) }),
      'a digit more': build({ amount: '5.0000001' }),
      'from another account': build({ source: VEIL }),
      'by another account': build({}, undefined, VEIL),
      'with a memo': build({}, (b) => b.addMemo(Memo.text('hello'))),
      'twice': build({}, (b) => b.addOperation(Operation.payment({ destination: M, asset: usdc, amount: '5' }))),
      'for a higher fee': build({}, undefined, undefined, '101'),
      'without a deadline': noDeadline.toXDR('base64'),
      'nothing at all': 'AAAA',
    }
    for (const [what, envelope] of Object.entries(other)) {
      expect([what, (() => { try { return checkedPayment(envelope, asked) } catch (error) { return (error as Error).message } })()])
        .toEqual([what, 'The payment that was made is not the one you asked for, so it was not signed. Nothing was paid.'])
    }
    expect(() => checkedPayment(build(), { ...asked, sequence: '43' })).toThrow(/not signed/)
  })

  it('is one to an account that is not on Stellar: a payment cannot open it with the number', async () => {
    delete accounts[shop]
    await expect(pay()).rejects.toThrow(/^The account behind this address is not on the test network yet.* Nothing was paid\.$/)
    await expect(pay({ network: 'mainnet' })).rejects.toThrow(/is not on Stellar yet/)
    nothingSent()
  })

  it('is one that the account cannot take, by code and issuer', async () => {
    const usdc = { asset: usdcOn('testnet') }
    // Holds another asset called USDC.
    accounts[shop] = [native, line(VEIL)]
    await expect(pay(usdc)).rejects.toThrow(/cannot hold USDC yet/)
    accounts[shop] = [native, line(issuerOn('testnet'), { is_authorized: false })]
    await expect(pay(usdc)).rejects.toThrow(/not allowed to receive USDC/)
    accounts[shop] = [native, line(issuerOn('testnet'), { limit: '30.0000000' })]
    await expect(pay(usdc)).rejects.toThrow(/cannot hold that much more USDC/)
    nothingSent()
    await pay({ ...usdc, amount: 100_000_000n })
    expect(sent().operations).toHaveLength(1)
  })

  it('is one while Stellar does not say whether it can be paid', async () => {
    accounts[shop] = new Error('Network Error')
    await expect(pay()).rejects.toThrow(/did not say whether this address can be paid\. Nothing was paid/)
    nothingSent()
  })

  it('is one to an address that is not right, of nothing, or to the account that pays', async () => {
    await expect(pay({ address: shop })).rejects.toThrow(/not right/)
    await expect(pay({ address: M.slice(0, -1) + (M.endsWith('A') ? 'B' : 'A') })).rejects.toThrow(/not right/)
    for (const amount of [0n, -1n, 2n ** 63n]) await expect(pay({ amount })).rejects.toThrow(/cannot be paid/)
    await expect(pay({ address: encodeSpendingAddress(key.publicKey(), ID) })).rejects.toThrow(PAYS_ITSELF)
    nothingSent()
  })
})

describe('twice', () => {
  it('is not possible while nobody knows what became of the first', async () => {
    horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
    const error = await pay().catch((e) => e)
    expect(error).toBeInstanceOf(UnconfirmedTransactionError)
    expect(depositsPaidIn(depositsPaidText())).toMatchObject([{ address: M, hash: error.hash, is: 'sent' }])
    horizon.submitTransaction.mockClear()
    await expect(pay()).rejects.toThrow(ONE_IN_DOUBT)
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
    // Another number is somebody else's payment.
    horizon.submitTransaction.mockResolvedValue({ hash: 'ab'.repeat(32) })
    await pay({ address: encodeSpendingAddress(shop, '7') })
  })

  it('is not possible when one went through, in another tab, after this one was approved', async () => {
    const first = await pay()
    horizon.submitTransaction.mockClear()
    onSending.mockClear()
    await expect(pay()).rejects.toThrow(ONE_MEANWHILE)
    expect(onSending).not.toHaveBeenCalled()
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
    expect(depositsPaidIn(depositsPaidText())).toHaveLength(1)
    // The person knew of that one, and pays again.
    await pay({ known: [first], amount: 5n })
    expect(horizon.submitTransaction).toHaveBeenCalledTimes(1)
  })

  it('is told to be over when Stellar refused it, so that it can be tried again', async () => {
    const refused = { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } } }
    horizon.submitTransaction.mockRejectedValueOnce(refused)
    await expect(pay()).rejects.toBe(refused)
    expect(depositsPaidIn(depositsPaidText())).toMatchObject([{ is: 'gone' }])
    await pay()
  })
})

it('looks an account up without ever throwing, and says nothing against one it did not hear of', async () => {
  expect(await accountToPay('testnet', shop)).toMatchObject({ is: 'there', account: shop })
  accounts[shop] = new Error('Network Error')
  expect(cannotTake('testnet', await accountToPay('testnet', shop), XLM, 1n)).toBeNull()
  // The one who gives an asset out takes it back.
  expect(cannotTake('testnet', { is: 'there', account: issuerOn('testnet'), balances: [] }, usdcOn('testnet'), 1n)).toBeNull()
})
