/**
 * The deposit addresses a wallet hands out: the list on this device, the link a
 * payer gets, and the list in a file.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

let mockNetwork: 'testnet' | 'mainnet' = 'testnet'
let mockOnMainnet = false
let mockContractsOnMainnet = true
jest.mock('../network', () => ({ ...jest.requireActual('../network'), getNetworkName: () => mockNetwork }))
jest.mock('../depositsOpen', () => ({
  depositsTriedHere: () => false,
  get DEPOSITS_ON_MAINNET() {
    return mockOnMainnet
  },
  get CONTRACT_ADDRESSES_ON_MAINNET() {
    return mockContractsOnMainnet
  },
}))

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { decodeMuxedContract, encodeMuxedContract } from '@veil/muxed-contract'

import { KNOWN_SAC_CONTRACT_IDS } from '../assets'
import {
  depositAddresses,
  depositAssets,
  depositListFile,
  makeDepositAddress,
  payLink,
  readAmount,
  readDepositListFile,
  readPayLink,
  renameDepositAddress,
  takeOffDepositAddress,
  type DepositAddress,
  type NewAddress,
} from '../depositAddresses'
import { forgetDeposits, readKept } from '../depositsKept'
import { decodeSpendingAddress, encodeSpendingAddress } from '../spendingAddress'
import { clearActiveNetworkWallet } from '../walletStorage'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 1))
const OTHER = StrKey.encodeContract(Buffer.alloc(32, 2))
const LISTED = `veil_deposits:testnet:addresses:${WALLET}`
const ORIGIN = 'https://veil.example'

const real = { set: Storage.prototype.setItem, get: Storage.prototype.getItem }

beforeEach(() => {
  forgetDeposits()
  localStorage.clear()
  mockNetwork = 'testnet'
  mockOnMainnet = false
  mockContractsOnMainnet = true
})
afterEach(() => {
  Storage.prototype.setItem = real.set
  Storage.prototype.getItem = real.get
  jest.restoreAllMocks()
})

function make(wanted: Partial<NewAddress> = {}, wallet = WALLET): DepositAddress {
  const result = makeDepositAddress(wallet, { name: 'Ada', fromLedger: 100, ...wanted })
  if (!result.ok) throw new Error(result.reason)
  return result.made
}
const reasonOf = (result: { ok: boolean }) => (result.ok ? null : (result as unknown as { reason: string }).reason)

describe('the assets that can be asked for', () => {
  it('are XLM, USDC and EURC, by the contracts of this network', () => {
    const testnet = depositAssets('testnet')
    expect(testnet.map((a) => a.code)).toEqual(['XLM', 'USDC', 'EURC'])
    expect(testnet[0].event).toBe('native')
    expect(testnet[1].contract).toBe(KNOWN_SAC_CONTRACT_IDS.testnet.USDC)
    expect(testnet[1].event).toMatch(/^USDC:G/)
    expect(depositAssets('mainnet')[1].contract).toBe(KNOWN_SAC_CONTRACT_IDS.mainnet.USDC)
    const all = [...testnet, ...depositAssets('mainnet')].map((a) => a.contract)
    expect(new Set(all).size).toBe(6)
  })
})

describe('making an address', () => {
  it('is the wallet’s own contract with a random number, and goes on top of the list', () => {
    const ada = make({ name: '  Ada ', asset: 'USDC', amount: '12.5', note: 'June rent' })
    const bob = make({ name: 'Bob' })
    expect(ada).toMatchObject({ name: 'Ada', asset: 'USDC', amount: 125_000_000n, note: 'June rent', fromLedger: 100 })
    expect(bob).toMatchObject({ asset: null, amount: null, note: '' })
    for (const { address, id } of [ada, bob]) {
      expect(id).toMatch(/^[1-9]\d*$/)
      expect(decodeMuxedContract(address)).toEqual({ contract: WALLET, id: BigInt(id) })
    }
    expect(depositAddresses(WALLET)).toEqual([bob, ada])
  })

  it('uses all 64 bits, never 0 and never a number that is on the list', () => {
    const drawn = [1n, 0n, 1n, 2n ** 64n - 1n]
    jest.spyOn(webcrypto, 'getRandomValues').mockImplementation(((bytes: Uint8Array) => {
      new DataView(bytes.buffer).setBigUint64(0, drawn.shift()!)
      return bytes
    }) as never)
    expect(make().id).toBe('1')
    expect(make().id).toBe('18446744073709551615')
    expect(depositAddresses(WALLET).map((entry) => entry.id)).toEqual(['18446744073709551615', '1'])
  })

  it.each([
    [{ name: '  ' }, /name/],
    [{ name: 'x'.repeat(61) }, /60 characters/],
    [{ note: 'x'.repeat(61) }, /60 characters/],
    [{ amount: '5' }, /what the amount is in/],
    [{ asset: 'XLM' as const, amount: '0' }, /amount/],
    [{ asset: 'XLM' as const, amount: '-5' }, /amount/],
    [{ asset: 'XLM' as const, amount: '1e3' }, /amount/],
    [{ asset: 'XLM' as const, amount: '1.12345678' }, /amount/],
    [{ asset: 'XLM' as const, amount: '922337203685.4775808' }, /amount/],
    [{ asset: 'DOGE' as never }, /DOGE/],
  ])('refuses %p with a reason, and keeps nothing', (wanted, reason) => {
    expect(reasonOf(makeDepositAddress(WALLET, { name: 'Ada', fromLedger: null, ...wanted }))).toMatch(reason)
    expect(depositAddresses(WALLET)).toEqual([])
  })

  it('is refused without the wallet’s own address, and on mainnet while that is closed', () => {
    const muxed = encodeMuxedContract(WALLET, 5n)
    for (const not of ['', muxed, WALLET.toLowerCase()]) expect(reasonOf(makeDepositAddress(not, { name: 'Ada', fromLedger: 1 }))).toMatch(/Open your wallet/)
    mockNetwork = 'mainnet'
    expect(reasonOf(makeDepositAddress(WALLET, { name: 'Ada', fromLedger: 1 }))).toMatch(/test network/)
    mockOnMainnet = true
    expect(make().name).toBe('Ada')
  })

  it('takes the characters that hide out of a name and a note', () => {
    const turned = String.fromCharCode(0x202e)
    const made = make({ name: `Ada${turned}\n Lovelace`, note: `Rent${String.fromCharCode(0x200b)}` })
    expect(made).toMatchObject({ name: 'Ada Lovelace', note: 'Rent' })
  })

  it('counts an amount exactly', () => {
    expect(readAmount('0.0000001')).toBe(1n)
    expect(readAmount('922337203685.4775807')).toBe(2n ** 63n - 1n)
    for (const not of ['', ' 5', '5.', '.5', '5,5', '+5', '0x5', '0.0', 'NaN', '5 ']) expect(readAmount(not)).toBeNull()
  })
})

describe('the list on this device', () => {
  it('is one for each wallet and network', () => {
    const ada = make()
    make({ name: 'Theirs' }, OTHER)
    mockNetwork = 'mainnet'
    expect(depositAddresses(WALLET)).toEqual([])
    mockNetwork = 'testnet'
    expect(depositAddresses(WALLET)).toEqual([ada])
  })

  it('renames and takes off one, and leaves the rest', () => {
    const ada = make()
    const bob = make({ name: 'Bob' })
    expect(renameDepositAddress(WALLET, ada.id, ' Ada L. ')).toMatchObject({ ok: true, kept: true })
    expect(depositAddresses(WALLET)).toEqual([bob, { ...ada, name: 'Ada L.' }])
    expect(reasonOf(renameDepositAddress(WALLET, ada.id, ''))).toMatch(/name/)
    expect(takeOffDepositAddress(WALLET, ada.id)).toEqual({ list: [bob], kept: true })
    expect(depositAddresses(WALLET)).toEqual([bob])
  })

  it('goes when the wallet is removed from this browser, on this network only', () => {
    make()
    localStorage.setItem(`veil_deposits:mainnet:addresses:${WALLET}`, 'mainnet’s')
    clearActiveNetworkWallet()
    expect(depositAddresses(WALLET)).toEqual([])
    expect(localStorage.getItem(`veil_deposits:mainnet:addresses:${WALLET}`)).toBe('mainnet’s')
  })

  it('works for as long as the page is open when storage is full, and says that it is not kept', () => {
    const ada = make()
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
    const result = makeDepositAddress(WALLET, { name: 'Bob', fromLedger: null })
    expect(result).toMatchObject({ ok: true, kept: false })
    expect(depositAddresses(WALLET).map((entry) => entry.name)).toEqual(['Bob', 'Ada'])
    // Once there is room again, the next change writes all of it.
    Storage.prototype.setItem = real.set
    expect(renameDepositAddress(WALLET, ada.id, 'Ada L.')).toMatchObject({ kept: true })
    expect(localStorage.getItem(LISTED)).toContain('Bob')
  })

  it('is empty, and does not throw, when storage is blocked', () => {
    make()
    Storage.prototype.getItem = Storage.prototype.setItem = () => {
      throw new DOMException('blocked', 'SecurityError')
    }
    expect(depositAddresses(WALLET)).toEqual([])
    expect(makeDepositAddress(WALLET, { name: 'Bob', fromLedger: null })).toMatchObject({ ok: true, kept: false })
    expect(depositAddresses(WALLET)).toHaveLength(1)
  })

  it.each(['{', 'null', '[]', '{"version":3,"addresses":[]}'])('puts %s aside instead of writing over it', (text) => {
    localStorage.setItem(LISTED, text)
    expect(depositAddresses(WALLET)).toEqual([])
    const ada = make()
    expect(depositAddresses(WALLET)).toEqual([ada])
    expect(localStorage.getItem(`${LISTED}:unread`)).toBe(text)
  })

  it('leaves out entries that are not right, and makes each address from the wallet itself', () => {
    const good = { id: '7', name: 'Ada', asset: null, amount: null, note: '', madeAt: 1, fromLedger: null }
    const bad = [
      null, 5, { ...good, id: 8 }, { ...good, id: '0' }, { ...good, id: '18446744073709551616' }, { ...good, id: '08' },
      { ...good, id: '9', name: '' }, { ...good, id: '9', asset: 'DOGE' }, { ...good, id: '9', amount: '5' },
      { ...good, id: '9', asset: 'XLM', amount: '-5' }, { ...good, id: '9', madeAt: 1e300 }, { ...good, id: '9', fromLedger: 1.5 },
      { ...good, name: 'The same number again' },
    ]
    const stranger = { ...good, address: encodeMuxedContract(OTHER, 7n) }
    localStorage.setItem(LISTED, JSON.stringify({ version: 1, addresses: [stranger, ...bad] }))
    expect(depositAddresses(WALLET)).toEqual([{ ...good, kind: 'contract', on: WALLET, address: encodeMuxedContract(WALLET, 7n) }])
  })
})

describe('the pay link', () => {
  const parts = (link: string) => {
    const url = new URL(link)
    return { address: url.pathname.replace('/pay/', ''), query: url.searchParams, whole: url }
  }

  it('says what to pay and to where, reads back the same, and leaves the private name out', () => {
    const made = make({ name: 'Ada Lovelace', asset: 'USDC', amount: '12.50', note: 'Rent & 50% of fuel?', fromLedger: 6396162 })
    const { address, query, whole } = parts(payLink(made, ORIGIN))
    expect(whole.origin).toBe(ORIGIN)
    expect(Object.fromEntries(query)).toEqual({ n: 'testnet', asset: 'USDC', amount: '12.5', for: 'Rent & 50% of fuel?', from: '6396162' })
    expect(whole.href).not.toMatch(/Lovelace/)
    expect(readPayLink(address, query)).toEqual({
      ok: true, network: 'testnet', address: made.address, contract: WALLET, id: made.id,
      asset: 'USDC', amount: 125_000_000n, note: 'Rent & 50% of fuel?', noteDropped: false, fromLedger: 6396162,
    })
  })

  it('leaves out what was not asked for', () => {
    const { address, query } = parts(payLink(make({ fromLedger: null }), ORIGIN))
    expect([...query.keys()]).toEqual(['n'])
    expect(readPayLink(address, query)).toMatchObject({ ok: true, asset: null, amount: null, note: '', fromLedger: null })
  })

  const W = encodeMuxedContract(WALLET, 7n)
  it.each([
    ['an address with a typing mistake', `${W.slice(0, -1)}${W.endsWith('A') ? 'B' : 'A'}`, 'n=testnet', /address/],
    ['a plain contract', WALLET, 'n=testnet', /address/],
    ['number 0', encodeMuxedContract(WALLET, 0n), 'n=testnet', /address/],
    ['no network', W, '', /which network/],
    ['another network', W, 'n=futurenet', /does not know/],
    ['mainnet, while that is closed', W, 'n=mainnet', /mainnet/],
    ['an asset nobody knows', W, 'n=testnet&asset=DOGE', /asset/],
    ['an asset in small letters', W, 'n=testnet&asset=usdc', /asset/],
    ['an empty asset', W, 'n=testnet&asset=', /asset/],
    ['& written as &amp;', W, 'n=testnet&amp;asset=XLM&amp;amount=5', /not right/],
    ['names in other letters', W, 'n=testnet&Asset=XLM&Amount=5', /not right/],
    ['an amount that is no number', W, 'n=testnet&asset=XLM&amount=ten', /amount/],
    ['an amount of nothing', W, 'n=testnet&asset=XLM&amount=0', /amount/],
    ['an amount with 8 decimals', W, 'n=testnet&asset=XLM&amount=1.00000001', /amount/],
    ['an amount below nothing', W, 'n=testnet&asset=XLM&amount=-1', /amount/],
    ['an amount of nothing in particular', W, 'n=testnet&amount=5', /of what/],
    ['two amounts', W, 'n=testnet&asset=XLM&amount=5&amount=500', /twice/],
  ])('is refused with a reason for %s', (_, address, query, reason) => {
    expect(reasonOf(readPayLink(address, query))).toMatch(reason)
  })

  it.each(['x'.repeat(61), `Rent${String.fromCharCode(0x202e)}`, 'two\nlines'])('drops the note %j, and says so', (note) => {
    const read = readPayLink(W, new URLSearchParams({ n: 'testnet', for: note }))
    expect(read).toMatchObject({ ok: true, note: '', noteDropped: true })
  })

  it.each(['0', '-1', '1.5', '4294967296', 'x', ''])('reads a first ledger of %j as none', (from) => {
    expect(readPayLink(W, new URLSearchParams({ n: 'testnet', from }))).toMatchObject({ ok: true, fromLedger: null })
  })

  it('takes no notice of what else a link carries', () => {
    expect(readPayLink(W, 'n=testnet&utm_source=x')).toMatchObject({ ok: true })
  })
})

describe('the list in a file', () => {
  it('comes back on another device', () => {
    const list = [make({ asset: 'XLM', amount: '5', note: 'Fuel' }), make({ name: 'Bob' })].reverse()
    const file = depositListFile(WALLET)
    expect(file.name).toMatch(/testnet.*\.json$/)
    forgetDeposits()
    const read = readDepositListFile(WALLET, file.text)
    expect(read).toMatchObject({ ok: true, added: 2, already: 0, unreadable: 0, kept: true })
    expect(new Set(depositAddresses(WALLET))).toEqual(new Set(list))
  })

  it('adds what is missing and leaves what is here as it is', () => {
    const ada = make()
    const bob = make({ name: 'Bob' })
    const file = depositListFile(WALLET).text
    takeOffDepositAddress(WALLET, bob.id)
    renameDepositAddress(WALLET, ada.id, 'Ada L.')
    expect(readDepositListFile(WALLET, file)).toMatchObject({ ok: true, added: 1, already: 1 })
    expect(depositAddresses(WALLET).map((entry) => entry.name).sort()).toEqual(['Ada L.', 'Bob'])
  })

  it('says how many entries it could not read', () => {
    make()
    const file = JSON.parse(depositListFile(WALLET).text)
    file.addresses.push({ id: 5 }, 'x')
    expect(readDepositListFile(WALLET, JSON.stringify(file))).toMatchObject({ ok: true, added: 0, already: 1, unreadable: 2 })
  })

  it.each([
    ['something else', () => 'hello', /not a list/],
    ['nothing', () => 'null', /not a list/],
    ['another kind of file', () => '{"addresses":[]}', /not a list/],
    ['a file from another wallet', (text: string) => text.replaceAll(WALLET, OTHER), /another wallet/],
    ['a file from mainnet', (text: string) => text.replace('"testnet"', '"mainnet"'), /for mainnet/],
    ['a newer file', (text: string) => text.replace('"version": 1', '"version": 3'), /newer/],
  ])('refuses %s with a reason, and changes nothing', (_, change, reason) => {
    make()
    const before = readKept('addresses', WALLET)
    expect(reasonOf(readDepositListFile(WALLET, change(depositListFile(WALLET).text)))).toMatch(reason)
    expect(readKept('addresses', WALLET)).toBe(before)
  })
})

describe('an address on the spending account', () => {
  const ACCOUNT = Keypair.random().publicKey()
  const onIt = (wanted: Partial<NewAddress> = {}) => make({ account: ACCOUNT, ...wanted })

  it('starts with M, and has the account and the number in it', () => {
    const made = onIt({ asset: 'USDC', amount: '5' })
    expect(made).toMatchObject({ kind: 'account', on: ACCOUNT, asset: 'USDC' })
    expect(decodeSpendingAddress(made.address)).toEqual({ address: made.address, account: ACCOUNT, id: made.id })
    expect(made.id).toMatch(/^[1-9]\d*$/)
  })

  // Breaks: an address on somebody's list turns from one kind into the other, and its payments are looked for in the wrong place.
  it('stays what it is beside one on the contract, also after a file', () => {
    const [w, m] = [make({ name: 'Ada' }), onIt({ name: 'Bola' })]
    expect(depositAddresses(WALLET)).toEqual([m, w])
    const { text } = depositListFile(WALLET)
    expect(JSON.parse(text)).toMatchObject({ version: 2, addresses: [{ kind: 'account', account: ACCOUNT }, {}] })
    expect(JSON.parse(text).addresses[1]).not.toHaveProperty('kind')
    takeOffDepositAddress(WALLET, w.id)
    takeOffDepositAddress(WALLET, m.id)
    expect(readDepositListFile(WALLET, text)).toMatchObject({ ok: true, added: 2, unreadable: 0 })
    expect(depositAddresses(WALLET).map(({ address }) => address).sort()).toEqual([w.address, m.address].sort())
  })

  it('is on the contract when the list says no kind, as every one from before', () => {
    const { id, name } = { id: '7', name: 'Ada' }
    localStorage.setItem(LISTED, JSON.stringify({ version: 1, addresses: [{ id, name, asset: null, amount: null, note: '', madeAt: 1, fromLedger: null }] }))
    expect(depositAddresses(WALLET)).toMatchObject([{ kind: 'contract', on: WALLET, address: encodeMuxedContract(WALLET, 7n) }])
  })

  it.each([
    ['another kind', { kind: 'pool' }],
    ['no account', { kind: 'account' }],
    ['a contract for an account', { kind: 'account', account: WALLET }],
  ])('is left out of the list with %s', (_, what) => {
    const good = { id: '7', name: 'Ada', asset: null, amount: null, note: '', madeAt: 1, fromLedger: null }
    localStorage.setItem(LISTED, JSON.stringify({ version: 2, addresses: [{ ...good, ...what }] }))
    expect(depositAddresses(WALLET)).toEqual([])
  })

  it('is refused for something that is no account', () => {
    expect(makeDepositAddress(WALLET, { name: 'Ada', fromLedger: 1, account: WALLET })).toMatchObject({ ok: false })
    expect(depositAddresses(WALLET)).toEqual([])
  })

  it('has a pay link that says the same back', () => {
    const made = onIt({ asset: 'XLM', amount: '2.5', note: 'Cakes' })
    const url = new URL(payLink(made, ORIGIN))
    const read = readPayLink(url.pathname.slice('/pay/'.length), url.searchParams)
    expect(read).toMatchObject({ ok: true, kind: 'account', contract: ACCOUNT, id: made.id, amount: 25_000_000n, asset: 'XLM', note: 'Cakes', network: 'testnet' })
  })

  it('is refused in a link with the number 0', () => {
    expect(readPayLink(encodeSpendingAddress(ACCOUNT, 0n), 'n=testnet')).toMatchObject({ ok: false })
  })

  describe('on mainnet, where the other kind is closed', () => {
    beforeEach(() => {
      mockNetwork = 'mainnet'
      mockOnMainnet = true
      mockContractsOnMainnet = false
    })

    it('is the only one that is made', () => {
      expect(makeDepositAddress(WALLET, { name: 'Ada', fromLedger: 1 })).toMatchObject({ ok: false })
      expect(onIt().address).toMatch(/^M/)
    })

    // Breaks: real money goes to a contract, where its owner may not be able to move it.
    it('is the only one that is paid', () => {
      expect(readPayLink(encodeMuxedContract(WALLET, 7n), 'n=mainnet')).toMatchObject({ ok: false, reason: expect.stringContaining('Do not pay it') })
      expect(readPayLink(encodeSpendingAddress(ACCOUNT, 7n), 'n=mainnet')).toMatchObject({ ok: true, network: 'mainnet' })
      mockOnMainnet = false
      expect(readPayLink(encodeSpendingAddress(ACCOUNT, 7n), 'n=mainnet')).toMatchObject({ ok: false })
    })
  })
})
