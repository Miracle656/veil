/**
 * Recovery with a paper phrase, through the screen itself: the wallet's spending
 * key must be the one made from that phrase, and must still be after a lock.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { p256 } from '@noble/curves/nist'
import { sha256 } from '@noble/hashes/sha2.js'
import { Keypair, rpc as SorobanRpc, StrKey, xdr } from '@stellar/stellar-sdk'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: push }) }))
// It asks the server whether mainnet is set up, which is not what is tested here.
jest.mock('../NetworkSwitcher', () => ({ NetworkSwitcher: () => null }))

import RecoverPage from '../../app/recover/page'
import { clearFeePayer, ensureFeePayer, keepableSpendingAccount, peekFeePayerAddress, resetFeePayer, spendingKeyOnlyHere } from '../../lib/feePayer'
import { deriveP256KeyPair } from '../../lib/recovery'
import { buildSignAuthEntry } from '../../lib/passkeySigner'
import { walletLocal, walletSession } from '../../lib/walletStorage'

// The published BIP-39 test vectors.
const PHRASES = [
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  'legal winner thank year wave sausage worth useful legal winner thank yellow',
]
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 5))

/** The contract's `get_signers` answer: this phrase's key is the wallet's only signer. */
const signersOf = (phrase: string) => ({
  transactionData: {},
  result: {
    retval: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvU32(0), val: xdr.ScVal.scvBytes(Buffer.from(deriveP256KeyPair(phrase).publicKey)) }),
    ]),
  },
})

async function recoverWith(phrase: string): Promise<string> {
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockResolvedValue(signersOf(phrase.trim().split(/\s+/).join(' ')) as never)
  const { container, unmount } = render(<RecoverPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Paper Backup' }))
  fireEvent.change(container.querySelector('input')!, { target: { value: WALLET } })
  fireEvent.change(container.querySelector('textarea')!, { target: { value: phrase } })
  fireEvent.click(screen.getByRole('button', { name: /^Recover/ }))
  await waitFor(() => expect(walletLocal.getItem('invisible_wallet_address')).toBe(WALLET))
  await waitFor(() => expect(walletLocal.getItem('veil_signer_secret')).not.toBeNull())
  unmount()
  return walletLocal.getItem('veil_signer_secret')!
}

afterEach(() => {
  jest.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'credentials')
  resetFeePayer()
  localStorage.clear()
  sessionStorage.clear()
})

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
/** What it says when a random spending key stayed, as the passkey or the words may make another account. */
const KEPT = /^This browser kept the spending account it already had\./
const answers = (phrase: string) =>
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockResolvedValue(signersOf(phrase) as never)

it('gives each phrase its own spending key, which Home then keeps', async () => {
  const keys: string[] = []
  for (const phrase of PHRASES) {
    resetFeePayer()
    localStorage.clear()
    sessionStorage.clear()
    const fromPhrase = await recoverWith(phrase)
    // Home asks for the key as it loads, here in a new session.
    clearFeePayer()
    expect((await ensureFeePayer(undefined, { passive: true }))!.secret()).toBe(fromPhrase)
    expect(walletLocal.getItem('veil_signer_secret')).toBe(fromPhrase)
    keys.push(fromPhrase)
  }
  expect(keys[0]).not.toBe(keys[1])
})

// Breaks: recovering the wallet that is already open here takes its random spending key, which has no other copy.
it('keeps a spending key that is only in this browser when it is this wallet that is recovered', async () => {
  const random = Keypair.random().secret()
  const holds = (wallet: string) => {
    walletLocal.setItem('invisible_wallet_address', wallet)
    walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
    walletLocal.setItem('veil_signer_secret', random)
  }
  const recovered = async () => {
    void recoverWith(PHRASES[0])
    await waitFor(() => expect(walletLocal.getItem('invisible_wallet_key_id')).toBe('recovery'))
    return walletLocal.getItem('veil_signer_secret')
  }
  holds(WALLET)
  expect(await recovered()).toBe(random)
  expect(spendingKeyOnlyHere()).toBe(true)

  resetFeePayer()
  holds(StrKey.encodeContract(Buffer.alloc(32, 6)))
  expect(await recovered()).not.toBe(random)
  expect(spendingKeyOnlyHere()).toBe(false)
})

// Breaks: the words make another spending account than the one that opens, and nothing says which one this is.
it.each([['kept', WALLET], ['taken from the words', StrKey.encodeContract(Buffer.alloc(32, 6))]])('says so only when the spending account here was kept (%s)', async (how, here) => {
  walletLocal.setItem('invisible_wallet_address', here)
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  walletLocal.setItem('veil_signer_secret', Keypair.random().secret())
  answers(PHRASES[0])
  render(<RecoverPage />)
  press('Paper Backup')
  type('Wallet address', WALLET)
  type('Your 12 words', PHRASES[0])
  press('Recover with phrase')
  await screen.findByRole('heading', { name: 'Wallet recovered' })
  expect(screen.queryByText(KEPT) !== null).toBe(how === 'kept')
})

describe('a phrase pasted with spaces of another kind', () => {
  const pasted = `\u00a0${PHRASES[1].replace(/ /g, '\u00a0')} `
  /** The key made from the words as they were typed, which this screen used until now. */
  const asTyped = async () => {
    const seed = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(pasted.trim()))
    return Keypair.fromRawEd25519Seed(Buffer.from(seed))
  }
  const realFetch = globalThis.fetch
  const horizon = jest.fn()
  beforeEach(() => {
    horizon.mockReset().mockResolvedValue({ ok: false, status: 404 })
    Object.assign(globalThis, { fetch: horizon })
  })
  afterEach(() => void Object.assign(globalThis, { fetch: realFetch }))

  // Breaks: the same 12 words give another spending account on another device.
  it('gives the spending account that the same words give when they are typed', async () => {
    const plain = await recoverWith(PHRASES[1])
    expect(horizon).not.toHaveBeenCalled()
    expect(keepableSpendingAccount()).toBe(Keypair.fromSecret(plain).publicKey())
    resetFeePayer()
    localStorage.clear()
    sessionStorage.clear()
    expect(await recoverWith(pasted)).toBe(plain)
    expect(horizon.mock.calls.map(([url]) => url)).toEqual([`https://horizon-testnet.stellar.org/accounts/${(await asTyped()).publicKey()}`])
  })

  it('works with words on several lines too', async () => {
    expect(await recoverWith(PHRASES[1].replace(/ /g, '\n  '))).toBe(await recoverWith(PHRASES[1]))
  })

  // Breaks: somebody who recovered like this before does not see what that account holds.
  it('opens the account it gave before when that is on Stellar, and no deposit is aimed at it', async () => {
    horizon.mockResolvedValue({ ok: true, status: 200 })
    const before = await asTyped()
    expect(await recoverWith(pasted)).toBe(before.secret())
    expect(keepableSpendingAccount()).toBeNull()
  })

  it.each([
    ['does not answer', () => horizon.mockRejectedValue(new TypeError('Failed to fetch'))],
    ['answers with an error', () => horizon.mockResolvedValue({ ok: false, status: 503 })],
  ])('changes nothing when Stellar %s', async (_case, stub) => {
    stub()
    answers(PHRASES[1])
    render(<RecoverPage />)
    press('Paper Backup')
    type('Wallet address', WALLET)
    type('Your 12 words', pasted)
    press('Recover with phrase')
    expect((await screen.findByRole('alert')).textContent).toBe('Veil could not reach Stellar. Check your connection and try again.')
    expect(walletLocal.getItem('invisible_wallet_address')).toBeNull()
    expect(walletLocal.getItem('veil_signer_secret')).toBeNull()
  })
})

describe('the screen', () => {
  it('opens on Passkey, and Paper Backup asks for the 12 words too', () => {
    render(<RecoverPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'Recover your wallet' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Passkey' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByLabelText('Your 12 words')).toBeNull()
    expect((screen.getByRole('button', { name: 'Verify with passkey' }) as HTMLButtonElement).disabled).toBe(true)

    type('Wallet address', WALLET)
    press('Paper Backup')
    expect(screen.getByRole('button', { name: 'Paper Backup' }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByLabelText('Wallet address') as HTMLInputElement).value).toBe(WALLET)
    expect((screen.getByRole('button', { name: 'Recover with phrase' }) as HTMLButtonElement).disabled).toBe(true)
    type('Your 12 words', PHRASES[0])
    expect((screen.getByRole('button', { name: 'Recover with phrase' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('stops at an address that cannot be a wallet, asks Stellar nothing, and goes back to the field', () => {
    const asked = answers(PHRASES[0])
    render(<RecoverPage />)
    const field = screen.getByLabelText('Wallet address')

    type('Wallet address', WALLET.slice(0, 30))
    press('Verify with passkey')
    expect(screen.getByRole('alert').textContent).toMatch(/^That is not a wallet address/)
    expect(field.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
    expect(document.activeElement).toBe(field)

    type('Wallet address', StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7)))
    expect(screen.queryByRole('alert')).toBeNull()
    press('Verify with passkey')
    expect(screen.getByRole('alert').textContent).toMatch(/spending address/)
    expect(asked).not.toHaveBeenCalled()
  })

  it('counts the words, and goes back to them', () => {
    const asked = answers(PHRASES[0])
    render(<RecoverPage />)
    press('Paper Backup')
    type('Wallet address', WALLET)
    type('Your 12 words', 'legal winner thank')
    press('Recover with phrase')
    expect(screen.getByRole('alert').textContent).toBe('The phrase has 12 words. You typed 3.')
    expect(document.activeElement).toBe(screen.getByLabelText('Your 12 words'))
    expect(asked).not.toHaveBeenCalled()
  })

  it('finds the wallet first, then waits for the passkey, and keeps the form when that is cancelled', async () => {
    let answer!: (value: unknown) => void
    jest
      .spyOn(SorobanRpc.Server.prototype, 'simulateTransaction')
      .mockReturnValue(new Promise((resolve) => { answer = resolve }) as never)
    let cancel!: (reason: Error) => void
    const get = jest.fn(() => new Promise((_, reject) => { cancel = reject }))
    Object.defineProperty(navigator, 'credentials', { value: { get }, configurable: true })

    render(<RecoverPage />)
    type('Wallet address', WALLET)
    press('Verify with passkey')
    const finding = await screen.findByRole('heading', { name: 'Finding your wallet' })
    expect(document.activeElement).toBe(finding)
    expect(get).not.toHaveBeenCalled()

    answer(signersOf(PHRASES[0]))
    const waiting = await screen.findByRole('heading', { name: 'Waiting for your passkey' })
    expect(document.activeElement).toBe(waiting)
    expect(get).toHaveBeenCalledTimes(1)

    cancel(new Error('The operation either timed out or was not allowed.'))
    expect((await screen.findByRole('alert')).textContent).toMatch(/^The passkey was cancelled/)
    expect((screen.getByLabelText('Wallet address') as HTMLInputElement).value).toBe(WALLET)
    expect(walletLocal.getItem('invisible_wallet_address')).toBeNull()
  })

  it.each([
    ['words of another wallet', () => answers(PHRASES[1]), /^Those 12 words do not open this wallet/],
    [
      'no wallet there',
      () => jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockResolvedValue({ error: 'MissingValue' } as never),
      /^Veil could not find this wallet on Stellar Testnet/,
    ],
    [
      'no connection',
      () => jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockRejectedValue(new Error('Network Error')),
      /^Veil could not reach Stellar/,
    ],
  ])('says so in plain words, and stores nothing: %s', async (_, stub, says) => {
    stub()
    render(<RecoverPage />)
    press('Paper Backup')
    type('Wallet address', WALLET)
    type('Your 12 words', PHRASES[0])
    press('Recover with phrase')
    expect((await screen.findByRole('alert')).textContent).toMatch(says)
    expect(walletLocal.getItem('invisible_wallet_address')).toBeNull()
  })

  it('says when this browser already has a wallet, and only then', () => {
    const says = /This browser already has a wallet/
    const { unmount } = render(<RecoverPage />)
    expect(screen.queryByText(says)).toBeNull()
    unmount()
    walletLocal.setItem('invisible_wallet_address', WALLET)
    render(<RecoverPage />)
    expect(screen.getByText(says)).toBeTruthy()
  })

  it('points to Safari from inside another app, for the passkey only', () => {
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram',
    )
    render(<RecoverPage />)
    expect(screen.getByRole('status').textContent).toMatch(/Open in Safari/)
    press('Paper Backup')
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('with the passkey', () => {
  const signer = p256.keygen()
  const made = new Uint8Array(32).fill(7)
  const itsKey = Keypair.fromRawEd25519Seed(Buffer.from(made))
  const realFetch = globalThis.fetch
  afterEach(() => void Object.assign(globalThis, { fetch: realFetch }))

  // Node 20's WebCrypto refuses jsdom's ArrayBuffer, which is not its own, but takes a view of it.
  const view = (x: unknown) => (Object.prototype.toString.call(x) === '[object ArrayBuffer]' ? new Uint8Array(x as ArrayBuffer) : x)
  beforeEach(() => {
    for (const name of ['digest', 'importKey', 'verify'] as const) {
      const real = (crypto.subtle[name] as (...args: unknown[]) => Promise<never>).bind(crypto.subtle)
      jest.spyOn(crypto.subtle, name).mockImplementation((...args: unknown[]) => real(...args.map(view)))
    }
  })

  /** Its passkey, and the wallet it opens. `itsKey`'s account is on Stellar. `prompt` answers each time the passkey is asked for. */
  const passkeyThere = (prompt: (nth: number) => 'with PRF' | 'without' | 'refused' = () => 'with PRF') => {
    jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockResolvedValue({
      transactionData: {},
      result: { retval: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: xdr.ScVal.scvU32(0), val: xdr.ScVal.scvBytes(Buffer.from(p256.getPublicKey(signer.secretKey, false))) })]) },
    } as never)
    Object.assign(globalThis, { PublicKeyCredential: class {}, fetch: async (url: string) => (url.endsWith(itsKey.publicKey()) ? { ok: true, status: 200 } : { ok: false, status: 404 }) })
    const get = jest.fn(async (_options: CredentialRequestOptions) => {
      const how = prompt(get.mock.calls.length)
      if (how === 'refused') throw Object.assign(new Error('The request is not allowed'), { name: 'NotAllowedError' })
      const authenticatorData = new Uint8Array(37)
      const clientDataJSON = new TextEncoder().encode('{}')
      const signed = new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)])
      const signature = p256.sign(sha256(signed), signer.secretKey).toBytes('der')
      const own = (bytes: Uint8Array) => new Uint8Array(bytes).buffer
      return {
        id: 'QUJDRA',
        response: { authenticatorData: own(authenticatorData), clientDataJSON: own(clientDataJSON), signature: own(signature) },
        getClientExtensionResults: () => (how === 'with PRF' ? { prf: { results: { first: own(made) } } } : {}),
      }
    })
    Object.defineProperty(navigator, 'credentials', { value: { get }, configurable: true })
    return get
  }

  /** Recovers WALLET with a passkey that makes `itsKey`, whose account is on Stellar. */
  async function recovered(prompt?: Parameters<typeof passkeyThere>[0]) {
    passkeyThere(prompt)
    render(<RecoverPage />)
    type('Wallet address', WALLET)
    press('Verify with passkey')
    await screen.findByRole('heading', { name: 'Wallet recovered' })
    const said = screen.queryByText(KEPT) !== null
    cleanup()
    return said
  }

  // Breaks: iPhones refuse a second prompt this long after the tap, and the wallet comes back with an empty account.
  it('asks for the passkey once, and opens the account it makes', async () => {
    expect(await recovered((nth) => (nth === 1 ? 'with PRF' : 'refused'))).toBe(false)
    expect(peekFeePayerAddress()).toBe(itsKey.publicKey())
    expect(localStorage.getItem('veil_feepayer_mode')).toBe('prf-raw')
    const asked = (navigator.credentials.get as jest.Mock).mock.calls
    expect(asked).toHaveLength(1)
    const salt = (asked[0][0].publicKey.extensions as { prf: { eval: { first: ArrayBuffer } } }).prf.eval.first
    expect(Buffer.from(new Uint8Array(salt)).toString()).toBe('invisible-wallet/prf/feepayer/v1')
  })

  it('still brings a wallet back whose passkey makes no key', async () => {
    await recovered((nth) => (nth === 1 ? 'without' : 'refused'))
    expect(localStorage.getItem('veil_feepayer_mode')).toBe('random')
    expect(peekFeePayerAddress()).not.toBeNull()
  })

  // Breaks: a wallet that comes back while Stellar is down is put on an empty account for good.
  it('gives it no key while Stellar is down, says so, and opens its own at the next try', async () => {
    passkeyThere()
    const works = globalThis.fetch
    Object.assign(globalThis, { fetch: async () => ({ ok: false, status: 503 }) })
    render(<RecoverPage />)
    type('Wallet address', WALLET)
    press('Verify with passkey')
    expect((await screen.findByRole('alert')).textContent).toBe('Veil could not reach Stellar. Check your connection and try again.')
    expect(peekFeePayerAddress()).toBeNull()
    expect(localStorage.getItem('veil_feepayer_mode')).toBeNull()
    Object.assign(globalThis, { fetch: works })
    press('Verify with passkey')
    await screen.findByRole('heading', { name: 'Wallet recovered' })
    expect(peekFeePayerAddress()).toBe(itsKey.publicKey())
  })

  // Breaks: recovering the wallet that is already open here takes its random spending key, which has no other copy.
  it.each([['pinned', 'random'], ['with another mode pinned', 'prf-raw'], ['with none pinned', null]])('keeps this wallet’s random spending key (%s)', async (_how, mode) => {
    const random = Keypair.random()
    walletLocal.setItem('invisible_wallet_address', WALLET)
    walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
    walletLocal.setItem('veil_signer_secret', random.secret())
    if (mode) localStorage.setItem('veil_feepayer_mode', mode)
    expect(await recovered()).toBe(true)
    expect(peekFeePayerAddress()).toBe(random.publicKey())
    expect(walletLocal.getItem('veil_signer_secret')).toBe(random.secret())
    // The other network goes by this too, so it is left as it was.
    expect(localStorage.getItem('veil_feepayer_mode')).toBe(mode)
  })

  it('takes away what another wallet left, and a key of this one that can be made again', async () => {
    for (const [wallet, note] of [[StrKey.encodeContract(Buffer.alloc(32, 6)), 'random'], [WALLET, 'legacy']]) {
      resetFeePayer()
      const left = Keypair.random()
      walletLocal.setItem('invisible_wallet_address', wallet)
      walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
      walletLocal.setItem('veil_signer_secret', left.secret())
      localStorage.setItem('veil_signer_secret_mode', `${note} ${left.publicKey()}`)
      expect(await recovered()).toBe(false)
      expect(peekFeePayerAddress()).toBe(itsKey.publicKey())
      expect(walletLocal.getItem('veil_signer_secret')).toBeNull()
    }
  })
})

describe('what the 12 words can sign for', () => {
  const recoverHere = () => {
    render(<RecoverPage />)
    press('Paper Backup')
    type('Wallet address', WALLET)
    type('Your 12 words', PHRASES[0])
    press('Recover with phrase')
  }

  // Breaks: the wallet opens, and then nothing can move what is in its contract.
  it('signs for the contract as soon as the wallet is back', async () => {
    answers(PHRASES[0])
    recoverHere()
    await screen.findByRole('heading', { name: 'Wallet recovered' })
    const { publicKey } = (await buildSignAuthEntry()(new Uint8Array(32)))!
    expect(Buffer.from(publicKey).equals(Buffer.from(deriveP256KeyPair(PHRASES[0]).publicKey))).toBe(true)
  })

  // Breaks: words that the contract does not list leave a key behind, or the person is told only to check the spelling.
  it('says so when the words were never saved on the wallet, and keeps nothing', async () => {
    answers(PHRASES[1])
    recoverHere()
    expect((await screen.findByRole('alert')).textContent).toMatch(/never saved on the wallet/)
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  // Breaks: a wallet that is not on Stellar has no words, and the person goes on trying them.
  it('says so when the wallet was never set up on Stellar', async () => {
    jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockResolvedValue({ error: 'HostError: Error(Storage, MissingValue)' } as never)
    recoverHere()
    expect((await screen.findByRole('alert')).textContent).toMatch(/never set up on Stellar.*browser where you made it/)
  })

  it('has the address ready when the words are typed again, without the warning about another wallet', () => {
    walletLocal.setItem('invisible_wallet_address', WALLET)
    walletLocal.setItem('invisible_wallet_key_id', 'recovery')
    walletSession.setItem('invisible_wallet_address', WALLET)
    render(<RecoverPage />)
    expect((screen.getByLabelText('Wallet address') as HTMLInputElement).value).toBe(WALLET)
    expect(screen.getByLabelText('Your 12 words')).toBeTruthy()
    expect(screen.queryByText(/already has a wallet/)).toBeNull()
    type('Wallet address', StrKey.encodeContract(Buffer.alloc(32, 6)))
    expect(screen.getByText(/already has a wallet/)).toBeTruthy()
  })

  // Breaks: the money moved with the words is gone from Home once the new passkey opens the wallet, and nothing said so.
  it('says on the Passkey tab which spending account the passkey leaves behind', () => {
    const account = Keypair.random().publicKey()
    walletLocal.setItem('invisible_wallet_address', WALLET)
    walletLocal.setItem('invisible_wallet_key_id', 'recovery')
    walletLocal.setItem('veil_signer_public_key', account)
    render(<RecoverPage />)
    expect(screen.queryByText(new RegExp(account))).toBeNull()
    press('Passkey')
    expect(screen.getByText(new RegExp(account)).textContent).toMatch(/opens another spending account.*keep your 12 words/)
  })

  // Breaks: whoever lost their only phone is sent to another device, and never told that the words need the address too.
  it('says that the address is needed with the words, and where else it can be', () => {
    render(<RecoverPage />)
    press('Paper Backup')
    expect(screen.getByText(/You need it as well as the words/)).toBeTruthy()
    expect(screen.getByText(/No other device\?.*beside your 12 words.*in their payment/)).toBeTruthy()
  })
})

// Breaks: a passkey that is the right one is told only to change network, and the wallet waits in the browser where it was made.
it('says so when the wallet of the passkey was never set up on Stellar', async () => {
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockResolvedValue({ error: 'HostError: Error(Storage, MissingValue)' } as never)
  render(<RecoverPage />)
  type('Wallet address', WALLET)
  press('Verify with passkey')
  expect((await screen.findByRole('alert')).textContent).toMatch(/never set up on Stellar.*only in the browser where you made it/)
})
