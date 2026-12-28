/** @jest-environment jsdom */
/**
 * The key of a spending account that is stored in this browser: which key is
 * used when the mode, one note for both networks, is missing or is about the
 * other network's wallet.
 */
import { webcrypto } from 'crypto'
import { TextEncoder, TextDecoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Keypair } from '@stellar/stellar-sdk'
import { deriveFeePayerSeedFromPrf, type PrfEvaluator } from '@veil/prf'
import { deriveFeePayerKeypair } from '@veil/sdk'

// One copy of the SDK for every load of the page below. It keeps nothing about the page, and with a
// copy for each of the 840 loads this file held 2.4 GB, and GitHub's runner ran out of memory.
const sdk = jest.requireActual('@stellar/stellar-sdk')
jest.doMock('@stellar/stellar-sdk', () => sdk)

type Network = 'testnet' | 'mainnet'
type FeePayer = typeof import('../feePayer')

const PASSKEY = 'QUJDRA'
const PHRASE = 'recovery'
const MODE = 'veil_feepayer_mode'
const SIGNER = 'veil_signer_secret'
const MODES = [null, 'prf', 'prf-raw', 'prf-hkdf', 'legacy', 'random', 'phrase']

const withPrf: PrfEvaluator = async () => new Uint8Array(32).fill(7)
const noPrf: PrfEvaluator = async () => null
const refused: PrfEvaluator = async () => { throw new Error('NotAllowedError') }

const slot = (name: string, network: Network) => (network === 'mainnet' ? `${name}_mainnet` : name)
const keptOn = (network: Network) => localStorage.getItem(slot(SIGNER, network))

/** The page as it loads on `network`: every module anew. */
function on(network: Network): FeePayer & { clearWallet: () => void } {
  localStorage.setItem('veil_network', network)
  jest.resetModules()
  return { ...require('../feePayer'), clearWallet: require('../walletStorage').clearActiveNetworkWallet }
}

/** A wallet as it is stored on `network`, its key kept there with or without the note of how it was made. */
function store(network: Network, { key, note, keyId = PASSKEY, where = localStorage }: { key: Keypair; note?: string; keyId?: string; where?: Storage }) {
  localStorage.setItem(slot('invisible_wallet_key_id', network), keyId)
  localStorage.setItem(slot('invisible_wallet_address', network), 'C-this-wallet')
  where.setItem(slot(SIGNER, network), key.secret())
  where.setItem(slot('veil_signer_public_key', network), key.publicKey())
  if (note) where.setItem(`${slot(SIGNER, network)}_mode`, `${note} ${key.publicKey()}`)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  // Not one of the first browsers, whose only slots were for whichever network was in use.
  localStorage.setItem('veil_storage_schema', 'v2-per-network')
  stellarHas()
})

/** Stellar has these accounts and no others. */
function stellarHas(...keys: Keypair[]) {
  const there = new Set(keys.map((k) => k.publicKey()))
  global.fetch = jest.fn(async (url: string) => {
    const ok = there.has(String(url).split('/').pop()!)
    return { ok, status: ok ? 200 : 404 }
  }) as unknown as typeof fetch
}

const make = {
  legacy: () => deriveFeePayerKeypair(PASSKEY),
  'prf-raw': async () => Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)),
  'prf-hkdf': async () => Keypair.fromRawEd25519Seed(Buffer.from(await deriveFeePayerSeedFromPrf(new Uint8Array(32).fill(7)))),
  phrase: async () => Keypair.random(),
  random: async () => Keypair.random(),
}
type Kind = keyof typeof make

describe.each<[Network, Network]>([['testnet', 'mainnet'], ['mainnet', 'testnet']])('a key stored on %s', (here, there) => {
  // Breaks: Veil saves another key over the only copy of one, and what its account holds or lent is gone.
  it.each([['noted', 'random'], ['from before notes', undefined]])('is still the one in use after an account is merged on the other network (random, %s)', async (_how, note) => {
    const random = await make.random()
    store(here, { key: random, note })
    localStorage.setItem(MODE, 'random')

    // What app/settings/danger does once an account is merged.
    const other = on(there)
    other.resetFeePayer()
    other.clearWallet()
    expect(localStorage.getItem(MODE)).toBeNull()

    for (const asked of [{ passive: true }, {}]) {
      const lib = on(here)
      expect((await lib.ensureFeePayer(withPrf, asked))!.secret()).toBe(random.secret())
      expect(keptOn(here)).toBe(random.secret())
      expect(lib.spendingKeyOnlyHere()).toBe(true)
    }
    // Nothing is pinned for it, as the other network would go by that too.
    expect(localStorage.getItem(MODE)).toBeNull()
  })

  it.each(Object.keys(make) as Kind[])('is used as it is, whatever is pinned, and only a random one is said to be only here (%s)', async (kind) => {
    const key = await make[kind]()
    const fromPrf = kind.startsWith('prf')
    for (const mode of MODES) for (const note of [kind, undefined]) for (const prf of [withPrf, noPrf, refused]) for (const passive of [true, false]) {
      localStorage.clear()
      sessionStorage.clear()
      store(here, { key, note, keyId: kind === 'phrase' ? PHRASE : PASSKEY, where: fromPrf ? sessionStorage : localStorage })
      if (mode) localStorage.setItem(MODE, mode)
      const lib = on(here)
      const state = [mode, note, passive]
      expect([...state, lib.spendingKeyOnlyHere()]).toEqual([...state, kind === 'random'])
      expect([...state, (await lib.ensureFeePayer(prf, { passive }))?.publicKey()]).toEqual([...state, key.publicKey()])
      expect(keptOn(here)).toBe(fromPrf ? null : key.secret())
      expect([...state, lib.spendingKeyOnlyHere()]).toEqual([...state, kind === 'random'])
    }
  })
})

// Breaks: a mainnet wallet made here cannot send any more once a test wallet of another kind has moved the one pin.
describe.each([['random', 'T1RIRVI'], ['phrase', PHRASE]])('a mainnet wallet that its passkey opens, when the pin is about a test wallet (%s)', (pin, keyId) => {
  const made = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7))
  const test = Keypair.random()
  beforeEach(() => {
    localStorage.setItem(slot('invisible_wallet_key_id', 'mainnet'), PASSKEY)
    localStorage.setItem(slot('veil_signer_public_key', 'mainnet'), made.publicKey())
    store('testnet', { key: test, keyId })
    localStorage.setItem(MODE, pin)
  })

  it('is opened by it, and the test wallet keeps its own key', async () => {
    expect((await on('mainnet').ensureFeePayer(withPrf))!.publicKey()).toBe(made.publicKey())
    expect(keptOn('mainnet')).toBeNull()
    expect((await on('testnet').ensureFeePayer(noPrf, { passive: true }))!.secret()).toBe(test.secret())
    expect(keptOn('testnet')).toBe(test.secret())
  })

  // Breaks: the same passkey has an account from the phone app or an older Veil too, and the wallet is moved to that one.
  it.each(['prf-raw', 'prf-hkdf'] as const)('is given the key of its own address, whichever of the passkey\u2019s accounts Stellar has (%s)', async (kind) => {
    const own = await make[kind]()
    localStorage.setItem(slot('veil_signer_public_key', 'mainnet'), own.publicKey())
    const all = [await make['prf-raw'](), await make['prf-hkdf'](), await make.legacy()]
    for (const there of [[], all, ...all.map((k) => [k])]) {
      stellarHas(...there)
      sessionStorage.clear()
      localStorage.setItem(MODE, pin)
      expect((await on('mainnet').ensureFeePayer(withPrf))!.publicKey()).toBe(own.publicKey())
      expect(localStorage.getItem(MODE)).toBe(kind)
    }
  })

  /** The wallet is as it was: no key was put in the place of its own, and its address is the same. */
  const untouched = (address: string) => {
    expect(keptOn('mainnet')).toBeNull()
    expect(sessionStorage.getItem(slot(SIGNER, 'mainnet'))).toBeNull()
    expect(localStorage.getItem(slot('veil_signer_public_key', 'mainnet'))).toBe(address)
    expect(localStorage.getItem(MODE)).toBe(pin)
  }

  // Breaks: the account of a key that is really gone is replaced by another one, and nobody is told.
  it('is not given the passkey\u2019s key when its address is not one that the passkey makes', async () => {
    const gone = Keypair.random().publicKey()
    localStorage.setItem(slot('veil_signer_public_key', 'mainnet'), gone)
    stellarHas(made, await make.legacy())
    expect(await on('mainnet').ensureFeePayer(withPrf)).toBeNull()
    untouched(gone)
  })

  // Breaks: a page that loads on an iPhone, where the passkey is refused without a tap, moves the wallet to an older account.
  it('is given no other key when the passkey does not make it this time', async () => {
    stellarHas(made, await make.legacy())
    for (const prf of [noPrf, refused]) {
      expect(await on('mainnet').ensureFeePayer(prf, { passive: true })).toBeNull()
      await expect(on('mainnet').ensureFeePayer(prf)).rejects.toThrow(/^Your passkey/)
      untouched(made.publicKey())
    }
  })
})

// Breaks: each tab makes a random key, the second is saved over the first, and money sent to the first cannot be reached.
it('two tabs that both set a wallet up end with one key', async () => {
  localStorage.setItem('invisible_wallet_key_id', PASSKEY)
  let answer = (_: null) => {}
  const slow = on('testnet').ensureFeePayer(() => new Promise((resolve) => { answer = resolve }))
  // The other tab has the same localStorage and a session of its own.
  const first = await on('testnet').ensureFeePayer(noPrf)
  sessionStorage.clear()
  answer(null)
  expect((await slow)!.secret()).toBe(first!.secret())
  expect(keptOn('testnet')).toBe(first!.secret())
})

describe('a tab that still holds a random key after the rest of the wallet is gone from the browser', () => {
  it('says the key may be only in this tab, and otherwise only in this browser', async () => {
    const key = await make.random()
    store('testnet', { key, note: 'random' })
    store('testnet', { key, note: 'random', where: sessionStorage })
    const lib = on('testnet')
    expect(lib.keyOnlyHereText()).toBe(lib.KEY_ONLY_HERE)
    localStorage.clear()
    expect(lib.spendingKeyOnlyHere()).toBe(true)
    expect(lib.keyOnlyHereText()).toMatch(/may now be only in this tab/)
  })
})
