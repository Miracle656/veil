/**
 * The passkey of the test wallet that an agent's limits are tried on. The
 * website's file of this name asks the browser; this asks the phone
 * (lib/passkey.ts). The wallet is a v2 one on testnet, made for the session: its
 * owner is the passkey this phone has already.
 */
import { assertWithPrf as assertOnPhone, type PrfAssertion } from '../../../lib/passkey';
import { getPasskeyId, getPasskeyPublicKey } from '../../../lib/walletStore';
import { base64UrlToUint8Array, hexToUint8Array, uint8ArrayToBase64Url } from '../../../lib/webauthn';
import { tellPasskey } from '../passkeyAuth';

export type { PrfAssertion };

export type TestPasskey = {
  credentialId: Uint8Array;
  /** Uncompressed P-256 public key, 65 bytes. */
  publicKey: Uint8Array;
  /** `wallet`: the passkey of the Veil wallet on this phone. The app makes no other. */
  source: 'wallet' | 'test';
};

/** The passkey of the wallet on this phone, or null when there is none. */
export async function walletPasskey(): Promise<TestPasskey | null> {
  const [id, publicKeyHex] = await Promise.all([getPasskeyId(), getPasskeyPublicKey()]);
  if (!id || !publicKeyHex) return null;
  const publicKey = hexToUint8Array(publicKeyHex);
  return publicKey.length === 65 ? { credentialId: base64UrlToUint8Array(id), publicKey, source: 'wallet' } : null;
}

/** Sign `challenge` and evaluate PRF for one or two salts, in one prompt. */
export async function assertWithPrf(
  credentialId: Uint8Array,
  challenge: Uint8Array,
  salts: { first: Uint8Array; second?: Uint8Array },
): Promise<PrfAssertion> {
  tellPasskey('asked');
  const assertion = await assertOnPhone(uint8ArrayToBase64Url(credentialId), challenge, salts);
  tellPasskey('approved');
  return assertion;
}
