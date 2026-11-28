import { webcrypto } from 'crypto'
import { TextEncoder, TextDecoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { ed25519 } from '@noble/curves/ed25519'

import {
  STEALTH_META_ADDRESS_PREFIX,
  deriveStealthMetaKeys,
  deriveStealthPayment,
  parseEphemeralPublicKey,
  parseStealthMetaAddress,
  recoverStealthOneTimeKey,
  signWithStealthScalar,
  stealthMetaAddress,
} from '../stealth'

const signatureA = new Uint8Array(64).map((_, i) => i + 1)
const signatureB = new Uint8Array(64).map((_, i) => 200 - i)

describe('stealth addressing', () => {
  it('derives deterministic, distinct meta keys from the passkey signature', () => {
    const a1 = deriveStealthMetaKeys(signatureA)
    const a2 = deriveStealthMetaKeys(signatureA)
    const b = deriveStealthMetaKeys(signatureB)
    expect(a1).toEqual(a2)
    expect(a1.spendScalar).not.toBe(a1.viewScalar)
    expect(a1.spendScalar).not.toBe(b.spendScalar)
  })

  it('refuses a signature that is not 64 bytes', () => {
    expect(() => deriveStealthMetaKeys(new Uint8Array(32))).toThrow('64-byte')
  })

  it('round-trips the meta-address', () => {
    const meta = stealthMetaAddress(deriveStealthMetaKeys(signatureA))
    expect(meta.startsWith(STEALTH_META_ADDRESS_PREFIX)).toBe(true)
    expect(meta).toHaveLength(STEALTH_META_ADDRESS_PREFIX.length + 128)
    expect(() => parseStealthMetaAddress(meta)).not.toThrow()
    expect(() => parseStealthMetaAddress('veilstealth1:00')).toThrow()
  })

  it('lets the recipient, and only the recipient, recover the one-time key', () => {
    const keys = deriveStealthMetaKeys(signatureA)
    const payment = deriveStealthPayment(stealthMetaAddress(keys))

    expect(StrKey.isValidEd25519PublicKey(payment.oneTimePublicKey)).toBe(true)
    const recovered = recoverStealthOneTimeKey(keys, payment.ephemeralPublicKey)
    expect(recovered.publicKey).toBe(payment.oneTimePublicKey)

    const other = recoverStealthOneTimeKey(deriveStealthMetaKeys(signatureB), payment.ephemeralPublicKey)
    expect(other.publicKey).not.toBe(payment.oneTimePublicKey)
  })

  it('gives a fresh one-time address for every payment', () => {
    const meta = stealthMetaAddress(deriveStealthMetaKeys(signatureA))
    const a = deriveStealthPayment(meta)
    const b = deriveStealthPayment(meta)
    expect(a.oneTimePublicKey).not.toBe(b.oneTimePublicKey)
    expect(a.ephemeralPublicKey).not.toBe(b.ephemeralPublicKey)
  })

  it('rejects malformed and small-order ephemeral keys', () => {
    expect(() => parseEphemeralPublicKey('zz')).toThrow()
    expect(() => parseEphemeralPublicKey('00'.repeat(31))).toThrow('32 bytes')
    // The identity point (y = 1) is small-order.
    const identity = '01' + '00'.repeat(31)
    expect(() => parseEphemeralPublicKey(identity)).toThrow('prime-order')
  })

  it('signs with the bare one-time scalar in a way Stellar verifies', () => {
    const keys = deriveStealthMetaKeys(signatureA)
    const payment = deriveStealthPayment(stealthMetaAddress(keys))
    const oneTime = recoverStealthOneTimeKey(keys, payment.ephemeralPublicKey)
    const message = new Uint8Array(32).fill(7)

    const sig = signWithStealthScalar(oneTime.scalar, message)
    expect(sig).toHaveLength(64)
    expect(Keypair.fromPublicKey(oneTime.publicKey).verify(Buffer.from(message), Buffer.from(sig))).toBe(true)
    expect(ed25519.verify(sig, message, StrKey.decodeEd25519PublicKey(oneTime.publicKey))).toBe(true)
    // Deterministic nonce: same message, same signature; different message, different R.
    expect(signWithStealthScalar(oneTime.scalar, message)).toEqual(sig)
    expect(signWithStealthScalar(oneTime.scalar, new Uint8Array(32)).slice(0, 32)).not.toEqual(sig.slice(0, 32))
  })
})
