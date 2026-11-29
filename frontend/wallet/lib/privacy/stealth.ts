/**
 * Stealth addressing for Veil (#1323) — the ed25519 scalar arithmetic.
 *
 * A Veil wallet is a Soroban contract authorised by a P-256 passkey, so a
 * stealth payment cannot land in it directly. It lands at a one-time classic
 * G-address derived here, and `stealthSweep.ts` moves it in later.
 *
 * Scheme (dual-key stealth addressing over ed25519, the group Stellar uses):
 *
 *   meta keys   s, v        — spend and view scalars, derived from the passkey
 *   meta addr   S = s·G, V = v·G
 *   sender      picks r, publishes R = r·G, pays P = S + h·G
 *               where h = H(r·V) mod L
 *   recipient   h = H(v·R) mod L, one-time scalar p = s + h mod L, p·G == P
 *
 * The meta scalars are derived from the same signature as the SPP privacy keys
 * (`keys.ts`), made by the spending-account key, under their own domain
 * separators. No scalar is persisted: the one-time scalar is recomputed from
 * that key and the public ephemeral key `R` each time it is needed. `R` is not
 * on chain, so if the stored copy is lost before the sweep, recovering the
 * payment needs `R` from the sender again.
 *
 * `p` is a bare scalar with no ed25519 seed behind it, so `Keypair.fromSecret`
 * cannot represent it. {@link signWithStealthScalar} signs with the scalar
 * directly and produces a standard ed25519 signature that verifies under P.
 */

import { StrKey, hash } from '@stellar/stellar-sdk'
import { ed25519 } from '@noble/curves/ed25519'
import { mod } from '@noble/curves/abstract/modular'
import { bytesToNumberLE, numberToBytesLE } from '@noble/curves/abstract/utils'
import { sha512 } from '@noble/hashes/sha2'

import { PrivacyKeyError } from './keys'

export const STEALTH_SPEND_KEY_DOMAIN = 'veil-stealth/spend-key/v1'
export const STEALTH_VIEW_KEY_DOMAIN = 'veil-stealth/view-key/v1'
export const STEALTH_SHARED_DOMAIN = 'veil-stealth/shared/v1'
export const STEALTH_NONCE_DOMAIN = 'veil-stealth/nonce/v1'

/** Prefix of the human-readable meta-address: `veilstealth1:<S hex><V hex>`. */
export const STEALTH_META_ADDRESS_PREFIX = 'veilstealth1:'

const Point = ed25519.ExtendedPoint
type EdPoint = InstanceType<typeof Point>
const L = ed25519.CURVE.n

/** The recipient's meta keys. In-memory only; never stored or sent. */
export interface StealthMetaKeys {
  spendScalar: bigint
  viewScalar: bigint
}

/** A one-time key recovered by the recipient. In-memory only. */
export interface StealthOneTimeKey {
  /** The one-time scalar p. */
  scalar: bigint
  /** Full 56-character G-address for P = p·G. */
  publicKey: string
}

function utf8(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'utf8'))
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

function fromHex(value: string): Uint8Array {
  if (!/^[0-9a-fA-F]*$/.test(value) || value.length % 2 !== 0) {
    throw new PrivacyKeyError('Expected a hex string.')
  }
  return new Uint8Array(Buffer.from(value, 'hex'))
}

/** Hash to a non-zero scalar mod L (wide reduction of SHA-512). */
function hashToScalar(...parts: Uint8Array[]): bigint {
  const s = mod(bytesToNumberLE(sha512(concat(...parts))), L)
  if (s === BigInt(0)) throw new PrivacyKeyError('Derived a zero scalar.')
  return s
}

function scalarBytes(s: bigint): Uint8Array {
  return numberToBytesLE(s, 32)
}

/** Decode and validate a public point: on the curve, prime-order, not identity. */
function decodePoint(bytes: Uint8Array, what: string): EdPoint {
  let point: EdPoint
  try {
    point = Point.fromHex(bytes)
  } catch {
    throw new PrivacyKeyError(`${what} is not a valid ed25519 point.`)
  }
  if (point.is0() || point.isSmallOrder() || !point.isTorsionFree()) {
    throw new PrivacyKeyError(`${what} is not a prime-order ed25519 point.`)
  }
  return point
}

function pointToAddress(point: EdPoint): string {
  return StrKey.encodeEd25519PublicKey(Buffer.from(point.toRawBytes()))
}

/**
 * Derive the meta keys from the passkey-bound key-derivation signature (the
 * same 64-byte signature `keys.ts` derives the SPP keys from).
 */
export function deriveStealthMetaKeys(signature: Uint8Array): StealthMetaKeys {
  if (signature.length !== 64) {
    throw new PrivacyKeyError('Stealth key derivation needs a 64-byte signature.')
  }
  // SHA-256 the domain-separated signature first, the same shape keys.ts uses,
  // then widen to a scalar.
  const spendSeed = hash(Buffer.from(concat(utf8(STEALTH_SPEND_KEY_DOMAIN), signature)))
  const viewSeed = hash(Buffer.from(concat(utf8(STEALTH_VIEW_KEY_DOMAIN), signature)))
  return {
    spendScalar: hashToScalar(new Uint8Array(spendSeed)),
    viewScalar: hashToScalar(new Uint8Array(viewSeed)),
  }
}

/** The public meta-address a sender pays to. */
export function stealthMetaAddress(keys: StealthMetaKeys): string {
  const S = Point.BASE.multiply(keys.spendScalar).toRawBytes()
  const V = Point.BASE.multiply(keys.viewScalar).toRawBytes()
  return `${STEALTH_META_ADDRESS_PREFIX}${toHex(S)}${toHex(V)}`
}

/** Parse a meta-address into its spend and view points. */
export function parseStealthMetaAddress(meta: string): { spend: EdPoint; view: EdPoint } {
  const trimmed = meta.trim()
  if (!trimmed.startsWith(STEALTH_META_ADDRESS_PREFIX)) {
    throw new PrivacyKeyError('Not a Veil stealth meta-address.')
  }
  const body = trimmed.slice(STEALTH_META_ADDRESS_PREFIX.length)
  if (body.length !== 128) throw new PrivacyKeyError('Stealth meta-address has the wrong length.')
  return {
    spend: decodePoint(fromHex(body.slice(0, 64)), 'Spend key'),
    view: decodePoint(fromHex(body.slice(64)), 'View key'),
  }
}

function sharedScalar(sharedPoint: EdPoint): bigint {
  return hashToScalar(utf8(STEALTH_SHARED_DOMAIN), sharedPoint.toRawBytes())
}

/**
 * Sender side: derive the one-time address to pay for `meta`.
 *
 * `ephemeralScalar` is injectable for tests; otherwise it is drawn from
 * `crypto.getRandomValues`. The returned `ephemeralPublicKey` (R, hex) must be
 * handed to the recipient alongside the payment.
 */
export function deriveStealthPayment(
  meta: string,
  ephemeralScalar?: bigint,
): { oneTimePublicKey: string; ephemeralPublicKey: string } {
  const { spend, view } = parseStealthMetaAddress(meta)
  const r = ephemeralScalar ?? hashToScalar(crypto.getRandomValues(new Uint8Array(64)))
  const R = Point.BASE.multiply(r)
  const h = sharedScalar(view.multiply(r))
  const P = spend.add(Point.BASE.multiply(h))
  return { oneTimePublicKey: pointToAddress(P), ephemeralPublicKey: toHex(R.toRawBytes()) }
}

/** Normalise an ephemeral key given as 64 hex chars to its 32 bytes, validated. */
export function parseEphemeralPublicKey(ephemeralPublicKey: string): Uint8Array {
  const bytes = fromHex(ephemeralPublicKey.trim())
  if (bytes.length !== 32) throw new PrivacyKeyError('Ephemeral key must be 32 bytes (64 hex characters).')
  decodePoint(bytes, 'Ephemeral key')
  return bytes
}

/**
 * Recipient side: recover the one-time key for a payment announced with
 * ephemeral key `R`.
 */
export function recoverStealthOneTimeKey(keys: StealthMetaKeys, ephemeralPublicKey: string): StealthOneTimeKey {
  const R = decodePoint(parseEphemeralPublicKey(ephemeralPublicKey), 'Ephemeral key')
  const h = sharedScalar(R.multiply(keys.viewScalar))
  const scalar = mod(keys.spendScalar + h, L)
  if (scalar === BigInt(0)) throw new PrivacyKeyError('Derived a zero one-time key.')
  return { scalar, publicKey: pointToAddress(Point.BASE.multiply(scalar)) }
}

/**
 * Standard ed25519 signature (RFC 8032 verification equation) made with a bare
 * scalar. The nonce is deterministic — H(H(domain || p) || message) — so it
 * never depends on a random source and never repeats across messages.
 */
export function signWithStealthScalar(scalar: bigint, message: Uint8Array): Uint8Array {
  if (scalar <= BigInt(0) || scalar >= L) throw new PrivacyKeyError('Stealth scalar out of range.')
  const A = Point.BASE.multiply(scalar).toRawBytes()
  const prefix = sha512(concat(utf8(STEALTH_NONCE_DOMAIN), scalarBytes(scalar))).slice(32)
  // A zero nonce has negligible probability; nudge it so multiply() accepts it.
  const k = mod(bytesToNumberLE(sha512(concat(prefix, message))), L) || BigInt(1)
  const R = Point.BASE.multiply(k).toRawBytes()
  const e = mod(bytesToNumberLE(sha512(concat(R, A, message))), L)
  const S = mod(k + e * scalar, L)
  return concat(R, scalarBytes(S))
}
