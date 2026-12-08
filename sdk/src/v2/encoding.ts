import { Address, hash, nativeToScVal, xdr } from '@stellar/stellar-sdk';

/**
 * Wire formats of the v2 wallet (OpenZeppelin smart account, stellar-contracts
 * v0.8.0). Everything here is byte-exact against the contracts: the interop
 * fixture in contracts-v2/tests/fixtures is produced by this module and checked
 * by the contract tests, so a change here that breaks the encoding fails there.
 */

export const P256_PUBLIC_KEY_LENGTH = 65;
export const ML_DSA_65_PUBLIC_KEY_LENGTH = 1952;
export const ML_DSA_65_SIGNATURE_LENGTH = 3309;

/** A signer checked by a verifier contract: `Signer::External(verifier, keyData)`. */
export type ExternalSigner = {
    /** Contract address (C...) of the verifier. */
    verifier: string;
    /** Up to 256 bytes the account stores and hands to the verifier. */
    keyData: Uint8Array;
};

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));

/** A Soroban struct: a map keyed by field name, in sorted order. */
function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
    return xdr.ScVal.scvMap(
        Object.keys(fields)
            .sort()
            .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k]! })),
    );
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        if (a[i] !== b[i]) return a[i]! - b[i]!;
    }
    return a.length - b.length;
}

/** Host ordering of two external signers: verifier address, then key data. */
export function compareSigners(a: ExternalSigner, b: ExternalSigner): number {
    const byVerifier = compareBytes(
        Address.fromString(a.verifier).toScAddress().toXDR(),
        Address.fromString(b.verifier).toScAddress().toXDR(),
    );
    return byVerifier !== 0 ? byVerifier : compareBytes(a.keyData, b.keyData);
}

export function signerToScVal(signer: ExternalSigner): xdr.ScVal {
    if (signer.keyData.length === 0 || signer.keyData.length > 256) {
        throw new Error('Signer key data must be 1 to 256 bytes.');
    }
    return xdr.ScVal.scvVec([
        sym('External'),
        Address.fromString(signer.verifier).toScVal(),
        bytes(signer.keyData),
    ]);
}

/** The passkey signer: the 65-byte uncompressed P-256 public key. */
export function passkeySigner(webauthnVerifier: string, publicKey: Uint8Array): ExternalSigner {
    if (publicKey.length !== P256_PUBLIC_KEY_LENGTH || publicKey[0] !== 0x04) {
        throw new Error('Passkey public key must be a 65-byte uncompressed P-256 point.');
    }
    return { verifier: webauthnVerifier, keyData: publicKey };
}

/**
 * The post-quantum signer. The account stores SHA-256 of the ML-DSA-65 public
 * key (a full key does not fit in a signer); the key itself travels with each
 * signature and the verifier checks it against this hash.
 */
export function quantumSigner(mldsaVerifier: string, publicKey: Uint8Array): ExternalSigner {
    if (publicKey.length !== ML_DSA_65_PUBLIC_KEY_LENGTH) {
        throw new Error('ML-DSA-65 public key must be 1952 bytes.');
    }
    return { verifier: mldsaVerifier, keyData: new Uint8Array(hash(Buffer.from(publicKey))) };
}

/** `WebAuthnSigData`, XDR-encoded, as the passkey verifier reads it. */
export function encodeWebAuthnSigData(parts: {
    authenticatorData: Uint8Array;
    clientDataJSON: Uint8Array;
    /** Raw r ‖ s, low-S. */
    signature: Uint8Array;
}): Uint8Array {
    if (parts.signature.length !== 64) {
        throw new Error('WebAuthn signature must be exactly 64 bytes (r ‖ s).');
    }
    return struct({
        authenticator_data: bytes(parts.authenticatorData),
        client_data: bytes(parts.clientDataJSON),
        signature: bytes(parts.signature),
    }).toXDR();
}

/** `MlDsa65SigData`, XDR-encoded, as the ML-DSA verifier reads it. */
export function encodeMlDsaSigData(parts: { publicKey: Uint8Array; signature: Uint8Array }): Uint8Array {
    if (parts.publicKey.length !== ML_DSA_65_PUBLIC_KEY_LENGTH) {
        throw new Error('ML-DSA-65 public key must be 1952 bytes.');
    }
    if (parts.signature.length !== ML_DSA_65_SIGNATURE_LENGTH) {
        throw new Error('ML-DSA-65 signature must be 3309 bytes.');
    }
    return struct({
        public_key: bytes(parts.publicKey),
        signature: bytes(parts.signature),
    }).toXDR();
}

/**
 * The 32 bytes every signer of the account signs: SHA-256 of
 * `AuthDigestPreimage { account, signature_payload, context_rule_ids }`.
 * It binds the account, so a signature for one wallet is useless on another.
 */
export function authDigest(account: string, signaturePayload: Uint8Array, contextRuleIds: number[]): Uint8Array {
    if (signaturePayload.length !== 32) throw new Error('Signature payload must be 32 bytes.');
    const preimage = struct({
        account: Address.fromString(account).toScVal(),
        signature_payload: bytes(signaturePayload),
        context_rule_ids: xdr.ScVal.scvVec(contextRuleIds.map((id) => nativeToScVal(id, { type: 'u32' }))),
    });
    return new Uint8Array(hash(preimage.toXDR()));
}

/** `AuthPayload`: the credential the account's `__check_auth` takes. */
export function authPayload(
    signatures: { signer: ExternalSigner; sigData: Uint8Array }[],
    contextRuleIds: number[],
): xdr.ScVal {
    const sorted = [...signatures].sort((a, b) => compareSigners(a.signer, b.signer));
    for (let i = 1; i < sorted.length; i++) {
        if (compareSigners(sorted[i - 1]!.signer, sorted[i]!.signer) === 0) {
            throw new Error('The same signer appears twice.');
        }
    }
    return struct({
        context_rule_ids: xdr.ScVal.scvVec(contextRuleIds.map((id) => nativeToScVal(id, { type: 'u32' }))),
        signers: xdr.ScVal.scvMap(
            sorted.map((s) => new xdr.ScMapEntry({ key: signerToScVal(s.signer), val: bytes(s.sigData) })),
        ),
    });
}

/**
 * The address the factory deploys a wallet to, computed locally. Mirrors
 * `predict_address`: the salt is SHA-256 of `(signers, policies, salt)` with
 * the signers de-duplicated and sorted. Only wallets with no policies (the
 * hybrid wallet) are supported.
 *
 * Veil always deploys with salt 0. A second wallet from the same signers and
 * another salt would carry the same public keys, so anyone could tie the two
 * together and even compute the address. A user's other accounts get keys of
 * their own instead: see `privateAccount.ts` and ADR 0007.
 */
export function predictAccountAddress(opts: {
    networkPassphrase: string;
    factory: string;
    signers: ExternalSigner[];
    salt?: number;
}): string {
    const sorted = [...opts.signers].sort(compareSigners);
    const saltData = xdr.ScVal.scvVec([
        xdr.ScVal.scvVec(sorted.map(signerToScVal)),
        xdr.ScVal.scvMap([]),
        nativeToScVal(opts.salt ?? 0, { type: 'u32' }),
    ]);
    const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
        new xdr.HashIdPreimageContractId({
            networkId: hash(Buffer.from(opts.networkPassphrase)),
            contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
                new xdr.ContractIdPreimageFromAddress({
                    address: Address.fromString(opts.factory).toScAddress(),
                    salt: hash(saltData.toXDR()),
                }),
            ),
        }),
    );
    return Address.contract(hash(preimage.toXDR())).toString();
}
