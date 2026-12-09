/**
 * Passkey calls for the v2 test page: one prompt that signs a challenge and
 * evaluates PRF for one or two salts, and a throwaway test passkey for
 * browsers that hold no Veil wallet.
 */
import { derToRawSignature, extractP256PublicKey } from '@veil/sdk'

import { toPasskeyCeremonyError, PasskeyCeremonyError, PASSKEY_CANCELLED_MESSAGE } from '@/lib/passkeyOutcome'
import { walletLocal } from '@/lib/walletStorage'

export type TestPasskey = {
  credentialId: Uint8Array
  /** Uncompressed P-256 public key, 65 bytes. */
  publicKey: Uint8Array
  /** `wallet`: the passkey of the Veil wallet in this browser. `test`: made for this page. */
  source: 'wallet' | 'test'
}

export type PrfAssertion = {
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
  /** Raw r ‖ s, low-S. */
  signature: Uint8Array
  prfFirst: Uint8Array | null
  prfSecond: Uint8Array | null
}

const fromBase64Url = (s: string) => {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0))
}
const fromHex = (h: string) => Uint8Array.from(h.match(/.{2}/g) ?? [], (b) => parseInt(b, 16))
const buffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const bytes = (v: unknown): Uint8Array | null =>
  v instanceof ArrayBuffer ? new Uint8Array(v) : ArrayBuffer.isView(v) ? new Uint8Array(buffer(v as Uint8Array)) : null

/** The passkey of the Veil wallet already in this browser, if there is one. */
export function walletPasskey(): TestPasskey | null {
  const id = walletLocal.getItem('invisible_wallet_key_id')
  const publicKeyHex = walletLocal.getItem('invisible_wallet_public_key')
  if (!id || !publicKeyHex) return null
  const publicKey = fromHex(publicKeyHex)
  if (publicKey.length !== 65) return null
  return { credentialId: fromBase64Url(id), publicKey, source: 'wallet' }
}

/**
 * Make a passkey for this page only. It is asked for as non-discoverable, so
 * where the passkey manager honours that it does not show up when signing in
 * to a real wallet. Some managers save every passkey regardless; it is named
 * so it can be found and deleted.
 */
export async function createTestPasskey(): Promise<TestPasskey> {
  let credential: Credential | null
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Veil' },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: 'veil-v2-testnet-test',
          displayName: 'Veil v2 testnet test (safe to delete)',
        },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
        authenticatorSelection: { userVerification: 'required', residentKey: 'discouraged' },
        timeout: 60_000,
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    })
  } catch (error: unknown) {
    throw toPasskeyCeremonyError(error)
  }
  if (!credential) throw new PasskeyCeremonyError('cancelled', PASSKEY_CANCELLED_MESSAGE)
  const created = credential as PublicKeyCredential
  return {
    credentialId: new Uint8Array(created.rawId),
    publicKey: await extractP256PublicKey(created.response as AuthenticatorAttestationResponse),
    source: 'test',
  }
}

/** Sign `challenge` and evaluate PRF for one or two salts, in one prompt. */
export async function assertWithPrf(
  credentialId: Uint8Array,
  challenge: Uint8Array,
  salts: { first: Uint8Array; second?: Uint8Array },
): Promise<PrfAssertion> {
  let credential: Credential | null
  try {
    credential = await navigator.credentials.get({
      publicKey: {
        challenge: buffer(challenge),
        allowCredentials: [{ id: buffer(credentialId), type: 'public-key' }],
        userVerification: 'required',
        timeout: 60_000,
        extensions: {
          prf: { eval: { first: buffer(salts.first), ...(salts.second ? { second: buffer(salts.second) } : {}) } },
        } as AuthenticationExtensionsClientInputs,
      },
    })
  } catch (error: unknown) {
    throw toPasskeyCeremonyError(error)
  }
  if (!credential) throw new PasskeyCeremonyError('cancelled', PASSKEY_CANCELLED_MESSAGE)
  const assertion = credential as PublicKeyCredential
  const response = assertion.response as AuthenticatorAssertionResponse
  const results = (
    assertion.getClientExtensionResults() as { prf?: { results?: { first?: unknown; second?: unknown } } }
  ).prf?.results
  return {
    authenticatorData: new Uint8Array(response.authenticatorData),
    clientDataJSON: new Uint8Array(response.clientDataJSON),
    signature: derToRawSignature(response.signature),
    prfFirst: bytes(results?.first),
    prfSecond: bytes(results?.second),
  }
}
