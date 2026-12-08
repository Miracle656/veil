import { hash, xdr } from '@stellar/stellar-sdk';

import {
    authDigest,
    authPayload,
    encodeMlDsaSigData,
    encodeWebAuthnSigData,
    passkeySigner,
    quantumSigner,
} from './encoding';

/** What one passkey assertion gives back. */
export type PasskeyAssertion = {
    authenticatorData: Uint8Array;
    clientDataJSON: Uint8Array;
    /** Raw r ‖ s, low-S. */
    signature: Uint8Array;
};

export type HybridSigners = {
    /** Contract address of the WebAuthn verifier. */
    webauthnVerifier: string;
    /** Contract address of the ML-DSA-65 verifier. */
    mldsaVerifier: string;
    /** The wallet's passkey public key (65 bytes). */
    passkeyPublicKey: Uint8Array;
    /** The wallet's ML-DSA-65 public key (1952 bytes). */
    quantumPublicKey: Uint8Array;
};

/** Every `require_auth` in an entry is one context, so one rule id each. */
function countInvocations(inv: xdr.SorobanAuthorizedInvocation): number {
    return 1 + inv.subInvocations().reduce((n, sub) => n + countInvocations(sub), 0);
}

/** The host's signature payload for an address-credential entry. */
export function signaturePayload(
    networkPassphrase: string,
    nonce: xdr.Int64,
    signatureExpirationLedger: number,
    invocation: xdr.SorobanAuthorizedInvocation,
): Uint8Array {
    const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
        new xdr.HashIdPreimageSorobanAuthorization({
            networkId: hash(Buffer.from(networkPassphrase)),
            nonce,
            signatureExpirationLedger,
            invocation,
        }),
    );
    return new Uint8Array(hash(preimage.toXDR()));
}

/**
 * Sign one authorization entry of a v2 wallet with both of its keys.
 *
 * `sign` receives the 32-byte digest and must return the passkey assertion
 * made with that digest as the WebAuthn challenge, and the ML-DSA-65 signature
 * over the same digest. Doing both inside one callback is what lets an app use
 * a single passkey prompt: request the PRF output in the same assertion, derive
 * the post-quantum key from it, sign, and wipe the key.
 *
 * The entry is returned signed; the input is not modified.
 */
export async function signHybridAuthEntry(
    entry: xdr.SorobanAuthorizationEntry,
    opts: {
        networkPassphrase: string;
        /** The wallet address (C...). Must be the address the entry is for. */
        account: string;
        signatureExpirationLedger: number;
        signers: HybridSigners;
        /** Context rule to sign under. 0 is the wallet's hybrid rule. */
        contextRuleId?: number;
        sign(digest: Uint8Array): Promise<{ passkey: PasskeyAssertion; quantumSignature: Uint8Array }>;
    },
): Promise<xdr.SorobanAuthorizationEntry> {
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
    const credentials = signed.credentials();
    if (credentials.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) {
        throw new Error('Only address credentials can be signed by a wallet.');
    }
    const address = credentials.address();
    address.signatureExpirationLedger(opts.signatureExpirationLedger);

    const ruleIds = new Array<number>(countInvocations(signed.rootInvocation())).fill(opts.contextRuleId ?? 0);
    const payload = signaturePayload(
        opts.networkPassphrase,
        address.nonce(),
        opts.signatureExpirationLedger,
        signed.rootInvocation(),
    );
    const digest = authDigest(opts.account, payload, ruleIds);

    const { passkey, quantumSignature } = await opts.sign(digest);

    address.signature(
        authPayload(
            [
                {
                    signer: passkeySigner(opts.signers.webauthnVerifier, opts.signers.passkeyPublicKey),
                    sigData: encodeWebAuthnSigData(passkey),
                },
                {
                    signer: quantumSigner(opts.signers.mldsaVerifier, opts.signers.quantumPublicKey),
                    sigData: encodeMlDsaSigData({
                        publicKey: opts.signers.quantumPublicKey,
                        signature: quantumSignature,
                    }),
                },
            ],
            ruleIds,
        ),
    );
    return signed;
}
