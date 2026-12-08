import { Keypair, xdr } from '@stellar/stellar-sdk';

import { authDigest, authPayload, encodeMlDsaSigData, quantumSigner, type ExternalSigner } from './encoding';
import { hkdfSha256 } from './hkdf';
import { quantumKeyFromSeed, type MlDsa65, type QuantumKey } from './quantumKey';
import { signaturePayload } from './signAuthEntry';

/**
 * Private accounts: several wallets under one passkey that share nothing an
 * observer can see. See docs/adr/0007-private-accounts.md.
 *
 * A wallet's two signer keys are public and permanent, so two wallets made
 * from the same keys are linked for good, whatever the factory salt. A private
 * account therefore gets a key pair of its own for both signers:
 *
 *   passkey PRF, salt = "veil/prf/private-account/v1/<index>"
 *     -> HKDF-SHA256, info "veil/private-account/v1/ed25519"   -> Ed25519 seed
 *     -> HKDF-SHA256, info "veil/private-account/v1/ml-dsa-65" -> ML-DSA-65 seed
 *
 * The PRF salt carries the index, so signing for account 3 only ever puts
 * account 3's keys in memory. Both keys are still required on every
 * transaction (classical + post-quantum hybrid).
 *
 * What this gives up, stated plainly: the classical key of a private account
 * is a software key that the passkey unlocks, not a key held by the phone's
 * secure hardware. The main account keeps the hardware-held passkey as its
 * signer. A user who wants that for a private account too creates a separate
 * passkey for it and uses the ordinary hybrid path.
 *
 * THE STRINGS AND THE LAYOUT BELOW ARE FROZEN. They decide every private
 * account's address; changing one makes existing accounts unreachable. A new
 * scheme gets a new version tag ("v2") beside this one, never in place of it.
 * The test vectors in src/__tests__/v2-private.test.ts pin them.
 */
export const PRIVATE_ACCOUNT_SCHEME = 'veil/private-account/v1';

const utf8 = (s: string) => new TextEncoder().encode(s);

/** Largest account index. Keeps the salt a short decimal string. */
export const MAX_PRIVATE_ACCOUNT_INDEX = 0x7fffffff;

function checkIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index > MAX_PRIVATE_ACCOUNT_INDEX) {
        throw new Error('Private account index must be an integer from 0 to 2^31-1.');
    }
}

/** WebAuthn PRF salt for private account `index` (`prf.eval.first`). */
export function privateAccountPrfSalt(index: number): Uint8Array {
    checkIndex(index);
    return utf8(`veil/prf/private-account/v1/${index}`);
}

/**
 * WebAuthn PRF salt for the key that encrypts the list of a user's accounts.
 * It can never sign: learning it reveals which accounts belong together, not
 * how to spend from them. Fits in `prf.eval.second` of any assertion.
 */
export const DIRECTORY_PRF_SALT = utf8('veil/prf/account-directory/v1');

const ED25519_INFO = utf8(`${PRIVATE_ACCOUNT_SCHEME}/ed25519`);
const ML_DSA_INFO = utf8(`${PRIVATE_ACCOUNT_SCHEME}/ml-dsa-65`);
const DIRECTORY_INFO = utf8('veil/account-directory/v1/aes-256-gcm');

function hkdf(ikm: Uint8Array, info: Uint8Array): Uint8Array {
    if (ikm.length < 32) throw new Error('PRF output must be at least 32 bytes.');
    return hkdfSha256(ikm, info);
}

/** The two 32-byte seeds of a private account, from its own PRF output. */
export async function derivePrivateAccountSeeds(
    prfOutput: Uint8Array,
): Promise<{ ed25519Seed: Uint8Array; mlDsaSeed: Uint8Array }> {
    return { ed25519Seed: hkdf(prfOutput, ED25519_INFO), mlDsaSeed: hkdf(prfOutput, ML_DSA_INFO) };
}

export type PrivateAccountKeys = {
    /** 32-byte Ed25519 public key: what the account stores for this signer. */
    ed25519PublicKey: Uint8Array;
    /** 1952-byte ML-DSA-65 public key; the account stores its SHA-256. */
    quantumPublicKey: Uint8Array;
    /** Both signatures over the account's 32-byte auth digest. */
    sign(digest: Uint8Array): { ed25519Signature: Uint8Array; quantumSignature: Uint8Array };
    /** Overwrites the secrets. Call as soon as the signature is done. */
    destroy(): void;
};

/**
 * The keys of one private account. `prfOutput` must come from an assertion
 * made with {@link privateAccountPrfSalt} for that account's index. Hold the
 * result only for the length of one operation, then `destroy()` it.
 */
export async function privateAccountKeys(mlDsa: MlDsa65, prfOutput: Uint8Array): Promise<PrivateAccountKeys> {
    const { ed25519Seed, mlDsaSeed } = await derivePrivateAccountSeeds(prfOutput);
    const classical = Keypair.fromRawEd25519Seed(Buffer.from(ed25519Seed));
    const quantum: QuantumKey = quantumKeyFromSeed(mlDsa, mlDsaSeed);
    ed25519Seed.fill(0);
    mlDsaSeed.fill(0);
    let destroyed = false;
    return {
        ed25519PublicKey: new Uint8Array(classical.rawPublicKey()),
        quantumPublicKey: quantum.publicKey,
        sign(digest) {
            if (destroyed) throw new Error('These keys have been destroyed.');
            if (digest.length !== 32) throw new Error('Digest must be 32 bytes.');
            return {
                ed25519Signature: new Uint8Array(classical.sign(Buffer.from(digest))),
                quantumSignature: quantum.sign(digest),
            };
        },
        destroy() {
            quantum.destroy();
            destroyed = true;
        },
    };
}

/** The Ed25519 signer: the 32-byte public key, checked by OpenZeppelin's verifier. */
export function ed25519Signer(ed25519Verifier: string, publicKey: Uint8Array): ExternalSigner {
    if (publicKey.length !== 32) throw new Error('Ed25519 public key must be 32 bytes.');
    return { verifier: ed25519Verifier, keyData: publicKey };
}

export type PrivateVerifiers = {
    /** Contract address of the Ed25519 verifier. */
    ed25519Verifier: string;
    /** Contract address of the ML-DSA-65 verifier. */
    mldsaVerifier: string;
};

/** The signer pair a private account is deployed with. Always factory salt 0. */
export function privateAccountSigners(
    verifiers: PrivateVerifiers,
    keys: Pick<PrivateAccountKeys, 'ed25519PublicKey' | 'quantumPublicKey'>,
): ExternalSigner[] {
    return [
        ed25519Signer(verifiers.ed25519Verifier, keys.ed25519PublicKey),
        quantumSigner(verifiers.mldsaVerifier, keys.quantumPublicKey),
    ];
}

function countInvocations(inv: xdr.SorobanAuthorizedInvocation): number {
    return 1 + inv.subInvocations().reduce((n, sub) => n + countInvocations(sub), 0);
}

/**
 * Sign one authorization entry of a private account with both of its keys.
 * The entry is returned signed; the input is not modified. The transaction
 * that carries it should be submitted by a shared relayer, never by an
 * account that belongs to the user: the submitter is public.
 */
export function signPrivateAuthEntry(
    entry: xdr.SorobanAuthorizationEntry,
    opts: {
        networkPassphrase: string;
        /** The private account's address (C...). */
        account: string;
        signatureExpirationLedger: number;
        verifiers: PrivateVerifiers;
        keys: PrivateAccountKeys;
    },
): xdr.SorobanAuthorizationEntry {
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
    const credentials = signed.credentials();
    if (credentials.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) {
        throw new Error('Only address credentials can be signed by a wallet.');
    }
    const address = credentials.address();
    address.signatureExpirationLedger(opts.signatureExpirationLedger);

    const ruleIds = new Array<number>(countInvocations(signed.rootInvocation())).fill(0);
    const payload = signaturePayload(
        opts.networkPassphrase,
        address.nonce(),
        opts.signatureExpirationLedger,
        signed.rootInvocation(),
    );
    const digest = authDigest(opts.account, payload, ruleIds);
    const { ed25519Signature, quantumSignature } = opts.keys.sign(digest);
    const [classical, quantum] = privateAccountSigners(opts.verifiers, opts.keys);

    address.signature(
        authPayload(
            [
                // The Ed25519 verifier takes the raw 64-byte signature.
                { signer: classical!, sigData: ed25519Signature },
                {
                    signer: quantum!,
                    sigData: encodeMlDsaSigData({ publicKey: opts.keys.quantumPublicKey, signature: quantumSignature }),
                },
            ],
            ruleIds,
        ),
    );
    return signed;
}

// ---- The account directory: which accounts are mine, known only to me ----

export type AccountDirectoryEntry = {
    /** Derivation index for `derived` accounts; the app's own counter otherwise. */
    index: number;
    address: string;
    /** `derived`: keys from this module. `passkey`: a separate passkey of its own. */
    kind: 'derived' | 'passkey';
    label?: string;
};

export type AccountDirectory = { version: 1; accounts: AccountDirectoryEntry[] };

/**
 * AES-256-GCM, supplied by the app: WebCrypto in a browser ({@link webCryptoAead}),
 * `gcm` from @noble/ciphers on React Native, which has no `crypto.subtle`.
 * `encrypt` returns ciphertext with the 16-byte tag appended.
 */
export interface Aead {
    encrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array> | Uint8Array;
    decrypt(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array): Promise<Uint8Array> | Uint8Array;
    /** Defaults to `crypto.getRandomValues`. */
    randomBytes?(length: number): Uint8Array;
}

export const webCryptoAead: Aead = {
    async encrypt(key, nonce, plaintext) {
        const k = await globalThis.crypto.subtle.importKey('raw', new Uint8Array(key), 'AES-GCM', false, ['encrypt']);
        return new Uint8Array(
            await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(nonce) }, k, new Uint8Array(plaintext)),
        );
    },
    async decrypt(key, nonce, ciphertext) {
        const k = await globalThis.crypto.subtle.importKey('raw', new Uint8Array(key), 'AES-GCM', false, ['decrypt']);
        return new Uint8Array(
            await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(nonce) }, k, new Uint8Array(ciphertext)),
        );
    },
};

/** The 32-byte AES-256-GCM key for the directory, from the directory PRF output. */
export function deriveDirectoryKey(prfOutput: Uint8Array): Uint8Array {
    return hkdf(prfOutput, DIRECTORY_INFO);
}

const DIRECTORY_FORMAT = 1;
/** Plaintext is padded to a multiple of this, so the size hides the count. */
const DIRECTORY_BLOCK = 1024;

/**
 * Encrypt the directory. The result is safe to keep on a server or in cloud
 * backup: it is `0x01 ‖ 12-byte nonce ‖ ciphertext`, and its length says only
 * how many kilobytes of accounts there are.
 */
export async function sealDirectory(
    key: Uint8Array,
    directory: AccountDirectory,
    aead: Aead = webCryptoAead,
): Promise<Uint8Array> {
    const json = utf8(JSON.stringify(directory));
    const padded = new Uint8Array(Math.ceil((json.length + 1) / DIRECTORY_BLOCK) * DIRECTORY_BLOCK).fill(0x20);
    padded.set(json);
    const nonce = aead.randomBytes ? aead.randomBytes(12) : globalThis.crypto.getRandomValues(new Uint8Array(12));
    if (nonce.length !== 12) throw new Error('The nonce must be 12 bytes.');
    const sealed = await aead.encrypt(key, nonce, padded);
    const out = new Uint8Array(1 + nonce.length + sealed.length);
    out[0] = DIRECTORY_FORMAT;
    out.set(nonce, 1);
    out.set(sealed, 1 + nonce.length);
    return out;
}

/** Decrypt a directory. Throws if the key is wrong or the blob was altered. */
export async function openDirectory(
    key: Uint8Array,
    blob: Uint8Array,
    aead: Aead = webCryptoAead,
): Promise<AccountDirectory> {
    if (blob.length < 1 + 12 + 16 || blob[0] !== DIRECTORY_FORMAT) {
        throw new Error('Not an account directory this version can read.');
    }
    const plain = await aead.decrypt(key, blob.slice(1, 13), blob.slice(13));
    const directory = JSON.parse(new TextDecoder().decode(plain)) as AccountDirectory;
    if (directory.version !== 1 || !Array.isArray(directory.accounts)) {
        throw new Error('Not an account directory this version can read.');
    }
    return directory;
}

/** The index the next derived account takes: one past the highest in use. */
export function nextPrivateAccountIndex(directory: AccountDirectory): number {
    return directory.accounts
        .filter((a) => a.kind === 'derived')
        .reduce((next, a) => Math.max(next, a.index + 1), 0);
}

/**
 * Rebuild the list of derived accounts when the directory is lost. Walks the
 * indexes from 0 and stops after `gapLimit` in a row that were never deployed.
 *
 * `addressAt` must return the predicted address for an index (one passkey
 * prompt covers two indexes with `prf.eval.first` and `second`). `isDeployed`
 * asks the network; ask through a connection that is not tied to the user's
 * other accounts, because the questions themselves link the answers.
 */
export async function discoverPrivateAccounts(opts: {
    addressAt(index: number): Promise<string>;
    isDeployed(address: string): Promise<boolean>;
    gapLimit?: number;
    maxAccounts?: number;
}): Promise<AccountDirectoryEntry[]> {
    const gapLimit = opts.gapLimit ?? 1;
    const maxAccounts = opts.maxAccounts ?? 64;
    const found: AccountDirectoryEntry[] = [];
    let unused = 0;
    for (let index = 0; unused < gapLimit && index < maxAccounts; index++) {
        const address = await opts.addressAt(index);
        if (await opts.isDeployed(address)) {
            found.push({ index, address, kind: 'derived' });
            unused = 0;
        } else {
            unused++;
        }
    }
    return found;
}
