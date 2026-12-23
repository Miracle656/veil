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
 */
import { p256 } from '@noble/curves/nist'
import { sha256 } from '@noble/hashes/sha256'
import type { WebAuthnSignature } from '@veil/sdk'
import { bufferToHex, hexToUint8Array } from '@veil/utils'

import { hasNoPasskeyHere } from './feePayer'
import { walletConfig } from './network'
import { walletLocal, walletSession } from './walletStorage'

const ADDRESS = 'invisible_wallet_address'
const PUBLIC_KEY = 'invisible_wallet_public_key'
const PRIVATE_KEY = 'invisible_wallet_recovery_private_key'

/** Said when the words' key is not in this tab any more, and on Home beside the button that brings it back. */
export const WORDS_NEEDED =
  'Veil needs your 12 words again before it can do this. It forgets them when it locks and when the tab is closed. Go to Home and choose "Type my 12 words". Nothing was sent.'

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
  walletSession.setItem(PRIVATE_KEY, bufferToHex(privateKey))
}

/** Whether this wallet has no passkey here and its words are needed again before its contract can be asked for anything. */
export function needsWordsAgain(): boolean {
  return hasNoPasskeyHere() && !walletSession.getItem(PRIVATE_KEY)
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
  if (!kept) throw new PhraseKeyError(WORDS_NEEDED)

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
