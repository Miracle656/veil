/**
 * @jest-environment jsdom
 *
 * lib/phraseSigner.ts: a wallet that came back with its 12 words has no passkey
 * here, so the key made from them signs for its contract. Asked the way the app
 * asks: through buildSignAuthEntry, which moves money out, and through the SDK,
 * which adds a passkey or sets a guardian.
 *
 * Real: both signing paths, P-256, SHA-256 and the per-network storage. Fake:
 * navigator.credentials, so that "the passkey was asked" can be seen. A refusal
 * must come before anything is signed and must not hold a key.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { p256 } from '@noble/curves/nist'
import { sha256 } from '@noble/hashes/sha256'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { renderHook } from '@testing-library/react'
import { act } from 'react'
import { useInvisibleWallet } from '@veil/sdk'
import { bufferToHex } from '@veil/utils'

import { PHRASE_KEY_ID, makeWayFor } from '../feePayer'
import { setIdleTimeout } from '../idle-lock'
import { namespaceKey, setActiveNetwork, walletConfig } from '../network'
import { buildSignAuthEntry } from '../passkeySigner'
import { dropPhraseKey, howItIsApproved, keepPhraseKey, needsWordsAgain, notePhraseKeyUsed, passkeyOpensAnother, phraseSigner } from '../phraseSigner'
import { deriveP256KeyPair } from '../recovery'
import { clearActiveNetworkWallet, walletLocal, walletSession } from '../walletStorage'

// The published BIP-39 test vectors.
const mine = deriveP256KeyPair('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')
const other = deriveP256KeyPair('legal winner thank year wave sausage worth useful legal winner thank yellow')
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 5))
const OTHER_WALLET = StrKey.encodeContract(Buffer.alloc(32, 6))
const KEY_SLOT = 'invisible_wallet_recovery_private_key'
const payload = (n = 1) => sha256(new Uint8Array([n]))

/** What the recover page leaves behind after the words. */
function cameBack(keys = mine, wallet = WALLET) {
  walletLocal.setItem('invisible_wallet_address', wallet)
  walletLocal.setItem('invisible_wallet_key_id', PHRASE_KEY_ID)
  walletLocal.setItem('invisible_wallet_public_key', bufferToHex(keys.publicKey))
  walletSession.setItem('invisible_wallet_address', wallet)
  keepPhraseKey(keys.privateKey)
}

let passkey: jest.Mock
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  // What a browser says when it holds none of the passkeys it was asked for, or the person closes the prompt.
  passkey = jest.fn(async () => { throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError') })
  Object.defineProperty(navigator, 'credentials', { value: { get: passkey }, configurable: true, writable: true })
})

/** The two ways the app signs for the contract. */
const paths: [string, (p: Uint8Array) => Promise<unknown>][] = [
  ['moving money out', (p) => buildSignAuthEntry()(p)],
  ['the SDK', async (p) => {
    const { result } = renderHook(() => useInvisibleWallet(walletConfig))
    let answer: unknown
    let failed: unknown
    await act(async () => { await result.current.signAuthEntry(p).then((a) => { answer = a }, (e) => { failed = e }) })
    if (failed) throw failed
    return answer
  }],
]

/** The contract's own check (contracts/invisible_wallet): the signature, the challenge, the site and who was there. */
function contractAccepts(sig: any, p: Uint8Array, signer: Uint8Array): boolean {
  const client = JSON.parse(new TextDecoder().decode(sig.clientDataJSON))
  return bufferToHex(sig.publicKey) === bufferToHex(signer)
    && client.type === 'webauthn.get'
    && client.challenge === Buffer.from(p).toString('base64url')
    && client.origin === window.location.origin
    && bufferToHex(sig.authData.slice(0, 32)) === bufferToHex(sha256(new TextEncoder().encode(window.location.hostname)))
    && (sig.authData[32] & 0x05) === 0x05
    && p256.verify(sig.signature, sha256(new Uint8Array([...sig.authData, ...sha256(sig.clientDataJSON)])), signer, { lowS: true })
}

async function refusal(sign: (p: Uint8Array) => Promise<unknown>, p = payload()): Promise<string> {
  const err = await sign(p).then(() => null, (e: unknown) => e)
  expect(err).toBeInstanceOf(Error)
  for (const { privateKey } of [mine, other]) expect((err as Error).message).not.toContain(bufferToHex(privateKey))
  expect(passkey).not.toHaveBeenCalled()
  return (err as Error).message
}

describe.each(paths)('%s', (_name, sign) => {
  // Breaks: what is in the contract of a wallet that came back with its words cannot be moved by anyone.
  it('is signed by the words of a wallet that came back with them, and no passkey is asked for', async () => {
    cameBack()
    // Many, as Stellar refuses about half of the signatures that are made without care (high s).
    for (let n = 0; n < 24; n++) expect(contractAccepts(await sign(payload(n)), payload(n), mine.publicKey)).toBe(true)
    expect(passkey).not.toHaveBeenCalled()
  })

  // Breaks: a stored key signs for a person who has a passkey.
  it('asks the passkey, and only it, when the wallet has one, whatever is left in storage', async () => {
    cameBack()
    walletLocal.setItem(KEY_SLOT, bufferToHex(mine.privateKey))
    walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
    await sign(payload()).catch(() => null)
    expect(passkey).toHaveBeenCalledTimes(1)
    expect(phraseSigner()).toBeNull()
    expect(needsWordsAgain()).toBe(false)
  })

  // Breaks: the words of one wallet sign for another.
  it('refuses when the words are of another wallet', async () => {
    cameBack()
    keepPhraseKey(other.privateKey)
    expect(await refusal(sign)).toMatch(/not the ones of the wallet that is open here/)
  })

  // Breaks: a tab still open on one wallet signs with the key of the one that another tab brought back.
  it('refuses when another tab opened another wallet meanwhile', async () => {
    cameBack()
    walletLocal.setItem('invisible_wallet_address', OTHER_WALLET)
    expect(await refusal(sign)).toMatch(/not the ones of the wallet that is open here/)
    walletLocal.setItem('invisible_wallet_public_key', bufferToHex(other.publicKey))
    expect(await refusal(sign)).toMatch(/not the ones of the wallet that is open here/)
  })

  // Breaks: the words' key is still there after a lock.
  it('needs the words again after a lock, which empties the session', async () => {
    cameBack()
    sessionStorage.clear()
    // What unlocking puts back, and a copy where it should not be.
    walletSession.setItem('invisible_wallet_address', WALLET)
    walletLocal.setItem(KEY_SLOT, bufferToHex(mine.privateKey))
    expect(needsWordsAgain()).toBe(true)
    expect(await refusal(sign)).toMatch(/needs your 12 words again/)
  })

  // Breaks: the key of a mainnet wallet signs on testnet.
  it('does not see the key of the other network', async () => {
    cameBack()
    const key = walletSession.getItem(KEY_SLOT)!
    walletSession.removeItem(KEY_SLOT)
    sessionStorage.setItem(namespaceKey(KEY_SLOT, 'mainnet'), key)
    expect(await refusal(sign)).toMatch(/needs your 12 words again/)
  })

  // Breaks: a page that does not lock, or a computer that slept through its timer, leaves the money open to whoever comes next.
  it('refuses once nobody has used the wallet for the time set in Settings, on whatever page', async () => {
    const now = jest.spyOn(Date, 'now')
    const start = Date.parse('2026-12-23T12:00:00Z')
    try {
      now.mockReturnValue(start)
      cameBack()
      now.mockReturnValue(start + 4 * 60_000)
      await sign(payload())
      notePhraseKeyUsed()
      now.mockReturnValue(start + 8 * 60_000)
      await sign(payload())
      now.mockReturnValue(start + 9 * 60_000)
      expect(needsWordsAgain()).toBe(true)
      expect(await refusal(sign)).toMatch(/needs your 12 words again/)
      setIdleTimeout('never')
      await sign(payload())
    } finally { now.mockRestore() }
  })

  // Breaks: a second tab, which began with a copy of the key, still signs after the first one locked, even once the words are typed again there.
  it('refuses in a tab whose copy is older than the last lock', async () => {
    const now = jest.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1_000_000)
      cameBack()
      const copy = { ...sessionStorage }
      now.mockReturnValue(1_001_000)
      dropPhraseKey({ everywhere: true })
      now.mockReturnValue(1_002_000)
      cameBack()
      await sign(payload())
      sessionStorage.clear()
      for (const [k, v] of Object.entries(copy)) sessionStorage.setItem(k, v)
      expect(walletSession.getItem(KEY_SLOT)).not.toBeNull()
      expect(await refusal(sign)).toMatch(/needs your 12 words again/)
    } finally { now.mockRestore() }
  })

  it('refuses a key that is none, and an approval that is not 32 bytes', async () => {
    for (const none of ['00', 'ff']) {
      cameBack()
      walletSession.setItem(KEY_SLOT, none.repeat(32))
      expect(await refusal(sign)).toMatch(/not the ones of the wallet/)
    }
    cameBack()
    await refusal(sign, new Uint8Array(31))
  })
})

// Breaks: the key is written where a lock does not reach.
it('is kept in this tab only', () => {
  cameBack()
  expect(needsWordsAgain()).toBe(false)
  expect(JSON.stringify({ ...localStorage })).not.toContain(bufferToHex(mine.privateKey))
})

// Breaks: recovering with a passkey, or resetting, leaves the key of the words behind.
it('goes when another way into a wallet is stored, and when the wallet is reset', () => {
  cameBack()
  makeWayFor(WALLET)
  expect(walletSession.getItem(KEY_SLOT)).toBeNull()
  cameBack()
  clearActiveNetworkWallet()
  expect(walletSession.getItem(KEY_SLOT)).toBeNull()
})

// Breaks: after a look at the other network, the wallet signs again and nobody typed the words.
it('goes when the network is changed', () => {
  cameBack()
  setActiveNetwork('mainnet') // jsdom loads nothing: this page stays on testnet
  expect(walletSession.getItem(KEY_SLOT)).toBeNull()
})

it('tells a wallet that is open with its words which account a passkey leaves behind, and no other wallet', () => {
  const account = Keypair.random()
  walletLocal.setItem('veil_signer_public_key', account.publicKey())
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  expect(passkeyOpensAnother()).toBeNull()
  cameBack()
  expect(passkeyOpensAnother()).toContain(account.publicKey())
})

// Breaks: a key that is only in this browser is said to come back with the 12 words, and somebody clears the browser.
it('does not say that the words open an account whose key is only in this browser', () => {
  const account = Keypair.random()
  cameBack()
  walletLocal.setItem('veil_signer_secret', account.secret())
  walletLocal.setItem('veil_signer_public_key', account.publicKey())
  localStorage.setItem('veil_signer_secret_mode', `random ${account.publicKey()}`)
  expect(passkeyOpensAnother()).toBeNull()
  localStorage.setItem('veil_signer_secret_mode', `phrase ${account.publicKey()}`)
  expect(passkeyOpensAnother()).toContain(account.publicKey())
})

it('says what approves the move', () => {
  expect(howItIsApproved()).toMatch(/passkey\.$/)
  cameBack()
  expect(howItIsApproved()).toMatch(/12 words approve it/)
})
