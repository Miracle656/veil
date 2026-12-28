/**
 * The other way to sign for the wallet's contract: with the key made from its
 * 12 words, for a wallet that came back with them and has no passkey here.
 *
 * Whoever signs asks {@link phraseSigner} first (lib/passkeySigner.ts, and the
 * SDK through `walletConfig`). It gives null for a wallet with a passkey, which
 * is then asked as always: nothing about the browser's own passkey prompt is
 * changed, and a key that was left behind never answers for a passkey.
 *
 * The key is in sessionStorage only, unlike the spending key. The inactivity
 * lock and closing the tab take it, and typing the 12 words brings it back.
 *
 * No prompt stands between this key and the money, so the lock must hold on
 * every page (components/PhraseKeyLock.tsx) and in every tab: a tab opened from
 * this one starts with a copy. So the last time the wallet was used, in any tab,
 * and the last lock are kept in localStorage, and the key signs only while the
 * first is recent and the second is older than the key. A tab that slept through
 * its own timer, or one that the browser brought back, is refused by that too.
 */
import { p256 } from '@noble/curves/nist'
import { sha256 } from '@noble/hashes/sha256'
import type { WebAuthnSignature } from '@veil/sdk'
import { bufferToHex, hexToUint8Array } from '@veil/utils'

import { hasNoPasskeyHere, peekFeePayerAddress, spendingKeyOnlyHere } from './feePayer'
import { getIdleTimeout, idleTimeoutToMs } from './idle-lock'
import { namespaceKey, walletConfig } from './network'
import { walletLocal, walletSession } from './walletStorage'

const ADDRESS = 'invisible_wallet_address'
const PUBLIC_KEY = 'invisible_wallet_public_key'
const PRIVATE_KEY = 'invisible_wallet_recovery_private_key'

/** Said when the words' key is not in this tab any more, and on Home beside the button that brings it back. */
export const WORDS_NEEDED =
  'Veil needs your 12 words again before it can do this. It forgets them when it locks and when the tab is closed. Go to Home and choose "Type my 12 words". Nothing was sent.'

/**
 * When the key was typed, in this tab beside it and per network like it, and when any tab was last used or locked.
 * Those two are one for both networks: a lock on one ends the words of the other too.
 */
const SINCE = () => `${namespaceKey(PRIVATE_KEY)}_since`
const LAST_USED = () => `${namespaceKey('veil_words')}_used_at`
export const LAST_LOCKED = () => `${namespaceKey('veil_words')}_locked_at`

const timeIn = (store: Storage, slot: string): number => {
  try { return Number(store.getItem(slot)) || 0 } catch { return 0 }
}
const writeNow = (store: Storage, slot: string) => {
  try { store.setItem(slot, String(Date.now())) } catch { /* blocked: the key is then refused, and the words are asked for */ }
}

/** What the 12 words can save, and what they cannot. Said where they are made and where they are typed. */
export const WORDS_BRING_BACK =
  'The 12 words bring back what is in your wallet’s own address, which starts with C. They do not bring back your spending account, which starts with G. The words open another one, and what was in the old one stays with the passkey or the browser you used.'

const NOT_THIS_WALLET =
  'The 12 words in this tab are not the ones of the wallet that is open here. Recover the wallet again with its own words. Nothing was sent.'

/** The words' key is not here, or is not this wallet's. The message is for the screen and never holds a key. */
export class PhraseKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PhraseKeyError'
  }
}

/** Keep the key of the words that were just typed, for this tab until it locks. Only once its contract has listed it as a signer. */
export function keepPhraseKey(privateKey: Uint8Array): void {
  writeNow(sessionStorage, SINCE())
  writeNow(localStorage, LAST_USED())
  // Typed now, so every lock so far is an older one, even one noted while this computer's clock was ahead.
  const since = timeIn(sessionStorage, SINCE())
  if (timeIn(localStorage, LAST_LOCKED()) >= since) {
    try { localStorage.setItem(LAST_LOCKED(), String(since - 1)) } catch { /* blocked: the words are asked for again */ }
  }
  walletSession.setItem(PRIVATE_KEY, bufferToHex(privateKey))
}

/** Whether a key is in this tab, still good or not. */
export const holdsPhraseKey = (): boolean => walletSession.getItem(PRIVATE_KEY) !== null

/** Whether the key in this tab may not sign any more: nobody used the wallet for as long as Settings allows, or a tab locked. */
export function phraseKeyIsOver(): boolean {
  const since = timeIn(sessionStorage, SINCE())
  const longest = idleTimeoutToMs(getIdleTimeout())
  // A clock that was set back counts as over too.
  const idle = Date.now() - timeIn(localStorage, LAST_USED())
  return since <= timeIn(localStorage, LAST_LOCKED()) || (longest !== null && (idle < 0 || idle >= longest))
}

/** Somebody is using the wallet in this tab, so it stays open in all of them. */
export const notePhraseKeyUsed = (): void => writeNow(localStorage, LAST_USED())

/** Take the key out of this tab. `everywhere`: the other tabs do the same when they see it. */
export function dropPhraseKey({ everywhere = false } = {}): void {
  // Ended by a lock that every tab was already told of: this tab only hears of it late, as a phone's background tabs do.
  // Telling them again would lock the tab where the words were typed since.
  const told = timeIn(sessionStorage, SINCE()) <= timeIn(localStorage, LAST_LOCKED())
  walletSession.removeItem(PRIVATE_KEY)
  try { sessionStorage.removeItem(SINCE()) } catch { /* blocked: there is no key either */ }
  if (everywhere && !told) writeNow(localStorage, LAST_LOCKED())
}

/** Whether this wallet has no passkey here and its words are needed again before its contract can be asked for anything. */
export function needsWordsAgain(): boolean {
  return hasNoPasskeyHere() && (!holdsPhraseKey() || phraseKeyIsOver())
}

/** Said to somebody whose wallet is open with its words, wherever a passkey is about to open it instead. Null for any other. */
export function passkeyOpensAnother(): string | null {
  // A key that is only in this browser stays when a passkey opens the wallet (makeWayFor), and no words make it again.
  const account = hasNoPasskeyHere() && !spendingKeyOnlyHere() ? peekFeePayerAddress() : null
  return account &&
    `A passkey opens another spending account than your 12 words do. What is in this one (${account}) will not be on Home then. First send it to your wallet’s own address, which starts with C. Or keep your 12 words: they open this account again.`
}

/** What approves a move out of the wallet's contract, said beside the button. */
export const howItIsApproved = () =>
  hasNoPasskeyHere() ? 'Your 12 words approve it, as this wallet has no passkey here.' : 'You will be asked for your passkey.'

/**
 * What signs for the contract in place of a passkey, or null when this wallet
 * has a passkey, which is then the only thing that may sign. Answers at once,
 * so that a passkey prompt still comes straight from the tap.
 */
export function phraseSigner(): ((payload: Uint8Array) => Promise<WebAuthnSignature>) | null {
  return hasNoPasskeyHere() ? async (payload) => signWithWords(payload) : null
}

function signWithWords(payload: Uint8Array): WebAuthnSignature {
  // Asked again: another tab may have opened another wallet since.
  if (!hasNoPasskeyHere()) throw new PhraseKeyError(NOT_THIS_WALLET)
  if (payload.length !== 32) throw new PhraseKeyError('Only a 32-byte approval can be signed. Nothing was sent.')
  const kept = walletSession.getItem(PRIVATE_KEY)
  if (!kept || phraseKeyIsOver()) throw new PhraseKeyError(WORDS_NEEDED)

  // The wallet open in this tab is the one this browser keeps, and the key
  // makes the signer that its contract listed when the words were typed.
  const address = walletSession.getItem(ADDRESS)
  const listed = walletLocal.getItem(PUBLIC_KEY)
  let privateKey: Uint8Array
  let publicKey: Uint8Array
  try {
    privateKey = hexToUint8Array(kept)
    publicKey = p256.getPublicKey(privateKey, false)
  } catch {
    // Not a key at all. The library's own error could hold what it was given.
    throw new PhraseKeyError(NOT_THIS_WALLET)
  }
  if (!address || address !== walletLocal.getItem(ADDRESS) || bufferToHex(publicKey) !== listed) {
    throw new PhraseKeyError(NOT_THIS_WALLET)
  }
  return signAsPasskey(payload, privateKey, publicKey)
}

/** Base64url without padding, as a passkey writes the challenge. */
export function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

/**
 * What a passkey would answer for this site, signed by `privateKey`: the
 * contract knows one kind of signature, so the words' key gives that kind.
 */
export function signAsPasskey(
  challenge: Uint8Array,
  privateKey: Uint8Array,
  publicKey: Uint8Array,
  rpId: string = walletConfig.rpId ?? window.location.hostname,
  origin: string = window.location.origin,
): WebAuthnSignature {
  const authData = new Uint8Array(37)
  authData.set(sha256(new TextEncoder().encode(rpId)), 0)
  authData[32] = 0x05 // user present and user verified, which the contract asks for

  const clientDataJSON = new TextEncoder().encode(
    JSON.stringify({ type: 'webauthn.get', challenge: base64url(challenge), origin, crossOrigin: false }),
  )
  const message = new Uint8Array(authData.length + 32)
  message.set(authData, 0)
  message.set(sha256(clientDataJSON), authData.length)

  // Stellar refuses the other half of the possible signatures (high s), which this library may give unless told.
  const signature = p256.sign(sha256(message), privateKey, { lowS: true }).toCompactRawBytes()
  return { publicKey, authData, clientDataJSON, signature }
}
