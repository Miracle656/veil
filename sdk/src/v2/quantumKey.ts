import { ML_DSA_65_PUBLIC_KEY_LENGTH, ML_DSA_65_SIGNATURE_LENGTH } from './encoding';

/**
 * The ML-DSA-65 implementation the app supplies. The SDK does not bundle one:
 * pass `ml_dsa65` from `@noble/post-quantum/ml-dsa.js` through
 * {@link nobleMlDsa65}, or a native module (Secure Enclave, Android Keystore)
 * that implements the same two calls.
 */
export interface MlDsa65 {
    /** FIPS 204 key generation from a 32-byte seed. */
    keygen(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array };
    /** Pure ML-DSA signature over `message` under `context`. */
    sign(secretKey: Uint8Array, message: Uint8Array, context: Uint8Array): Uint8Array;
}

/** Adapts `ml_dsa65` from @noble/post-quantum (0.6 and later) to {@link MlDsa65}. */
export function nobleMlDsa65(ml_dsa65: {
    keygen(seed?: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array };
    sign(message: Uint8Array, secretKey: Uint8Array, opts?: { context?: Uint8Array }): Uint8Array;
}): MlDsa65 {
    return {
        keygen: (seed) => ml_dsa65.keygen(seed),
        sign: (secretKey, message, context) => ml_dsa65.sign(message, secretKey, { context }),
    };
}

/** FIPS 204 context string. Must equal `CONTEXT` in the ML-DSA verifier contract. */
export const ML_DSA_CONTEXT = new TextEncoder().encode('veil-smart-account/ml-dsa-65/v1');

/**
 * WebAuthn PRF salt for the post-quantum key. Distinct from the fee-payer and
 * local-encryption salts, so the three outputs of one passkey are unrelated.
 * It can ride in the same assertion that signs a transaction (`prf.eval.first`),
 * which is why a hybrid signature is still one prompt.
 */
export const QUANTUM_PRF_SALT = new TextEncoder().encode('veil/prf/ml-dsa-65/v1');

const QUANTUM_HKDF_INFO = new TextEncoder().encode('veil/ml-dsa-65/seed/v1');

/**
 * Derive the 32-byte ML-DSA-65 seed from raw WebAuthn PRF output (HKDF-SHA256).
 * The PRF secret is symmetric, so a quantum computer that breaks the passkey's
 * P-256 key learns nothing about this seed. Hold the result in memory only.
 */
export async function deriveQuantumSeedFromPrf(prfOutput: Uint8Array): Promise<Uint8Array> {
    if (prfOutput.length < 32) throw new Error('PRF output must be at least 32 bytes.');
    const baseKey = await globalThis.crypto.subtle.importKey(
        'raw', new Uint8Array(prfOutput), 'HKDF', false, ['deriveBits'],
    );
    const bits = await globalThis.crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: QUANTUM_HKDF_INFO },
        baseKey,
        256,
    );
    return new Uint8Array(bits);
}

export type QuantumKey = {
    publicKey: Uint8Array;
    /** Signs the account's 32-byte auth digest. */
    sign(digest: Uint8Array): Uint8Array;
    /** Overwrites the secret key. Call when the signature is done. */
    destroy(): void;
};

/** The post-quantum key for a seed. Deterministic: the same seed is the same key. */
export function quantumKeyFromSeed(mlDsa: MlDsa65, seed: Uint8Array): QuantumKey {
    if (seed.length !== 32) throw new Error('ML-DSA seed must be 32 bytes.');
    const { publicKey, secretKey } = mlDsa.keygen(seed);
    if (publicKey.length !== ML_DSA_65_PUBLIC_KEY_LENGTH) {
        throw new Error('The supplied ML-DSA implementation is not ML-DSA-65.');
    }
    let destroyed = false;
    return {
        publicKey,
        sign(digest) {
            if (destroyed) throw new Error('This key has been destroyed.');
            if (digest.length !== 32) throw new Error('Digest must be 32 bytes.');
            const signature = mlDsa.sign(secretKey, digest, ML_DSA_CONTEXT);
            if (signature.length !== ML_DSA_65_SIGNATURE_LENGTH) {
                throw new Error('The supplied ML-DSA implementation is not ML-DSA-65.');
            }
            return signature;
        },
        destroy() {
            secretKey.fill(0);
            destroyed = true;
        },
    };
}
