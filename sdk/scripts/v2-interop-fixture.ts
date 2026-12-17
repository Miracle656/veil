/**
 * Writes contracts-v2/tests/fixtures/interop.json: a v2 wallet address and a
 * complete hybrid credential, produced by the SDK's v2 module with a real
 * ML-DSA-65 implementation. The contract tests load it and check that the
 * factory deploys to that address and that the account accepts the credential,
 * so the client encoding and the contracts can never drift apart silently.
 *
 *   npm run v2:fixture        (from sdk/)
 */
import { createECDH, createHash, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { Keypair, StrKey } from '@stellar/stellar-sdk';

import {
    allowanceGrantArgs,
    authDigest,
    authPayload,
    ed25519Signer,
    encodeMlDsaSigData,
    encodeWebAuthnSigData,
    nobleMlDsa65,
    passkeySigner,
    predictAccountAddress,
    privateAccountKeys,
    privateAccountSigners,
    quantumKeyFromSeed,
    quantumSigner,
} from '../src/v2';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const contract = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));
const sha256 = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());

const networkPassphrase = 'Veil v2 interop fixture';
const factory = contract(0x0f);
const webauthnVerifier = contract(0x01);
const mldsaVerifier = contract(0x02);

// The same keys the contract tests build: P-256 scalar 0x07.., ML-DSA seed 0x09..
const p256Secret = Buffer.alloc(32, 7);
const ecdh = createECDH('prime256v1');
ecdh.setPrivateKey(p256Secret);
const passkeyPublicKey = new Uint8Array(ecdh.getPublicKey());
const p256Key = createPrivateKey({
    format: 'jwk',
    key: {
        kty: 'EC',
        crv: 'P-256',
        d: p256Secret.toString('base64url'),
        x: Buffer.from(passkeyPublicKey.slice(1, 33)).toString('base64url'),
        y: Buffer.from(passkeyPublicKey.slice(33)).toString('base64url'),
    },
});

const quantum = quantumKeyFromSeed(nobleMlDsa65(ml_dsa65), new Uint8Array(32).fill(9));

const signers = [
    passkeySigner(webauthnVerifier, passkeyPublicKey),
    quantumSigner(mldsaVerifier, quantum.publicKey),
];
const account = predictAccountAddress({ networkPassphrase, factory, signers, salt: 0 });

const signaturePayload = new Uint8Array(32).fill(5);
const ruleIds = [0];
const digest = authDigest(account, signaturePayload, ruleIds);

// A WebAuthn assertion over the digest, as a platform authenticator makes it.
const clientDataJSON = new TextEncoder().encode(
    JSON.stringify({
        type: 'webauthn.get',
        challenge: Buffer.from(digest).toString('base64url'),
        origin: 'https://app.useveilapp.xyz',
        crossOrigin: false,
    }),
);
const authenticatorData = new Uint8Array([...sha256(new TextEncoder().encode('app.useveilapp.xyz')), 0x05, 0, 0, 0, 0]);
const signed = new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]);
const raw = new Uint8Array(nodeSign('sha256', signed, { key: p256Key, dsaEncoding: 'ieee-p1363' }));
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
let s = BigInt('0x' + hex(raw.slice(32)));
if (s > N / 2n) s = N - s;
const signature = new Uint8Array([...raw.slice(0, 32), ...Buffer.from(s.toString(16).padStart(64, '0'), 'hex')]);

const credential = authPayload(
    [
        { signer: signers[0]!, sigData: encodeWebAuthnSigData({ authenticatorData, clientDataJSON, signature }) },
        {
            signer: signers[1]!,
            sigData: encodeMlDsaSigData({ publicKey: quantum.publicKey, signature: quantum.sign(digest) }),
        },
    ],
    ruleIds,
);

async function main(): Promise<void> {
// A private account: its own Ed25519 and ML-DSA-65 keys, derived from the PRF
// output a passkey would give for account index 0 (here a fixed test value).
const ed25519Verifier = contract(0x03);
const privateKeys = await privateAccountKeys(nobleMlDsa65(ml_dsa65), new Uint8Array(32).fill(0x2a));
const privateSigners = privateAccountSigners({ ed25519Verifier, mldsaVerifier }, privateKeys);
const privateAccount = predictAccountAddress({ networkPassphrase, factory, signers: privateSigners });
const privateDigest = authDigest(privateAccount, signaturePayload, ruleIds);
const privateSigs = privateKeys.sign(privateDigest);
const privateCredential = authPayload(
    [
        { signer: privateSigners[0]!, sigData: privateSigs.ed25519Signature },
        {
            signer: privateSigners[1]!,
            sigData: encodeMlDsaSigData({ publicKey: privateKeys.quantumPublicKey, signature: privateSigs.quantumSignature }),
        },
    ],
    ruleIds,
);

// An allowance on the main wallet: one Ed25519 key, 100 units of one token
// per 1,000 ledgers. Rule 1, because rule 0 is the wallet's own.
const allowanceKey = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x21));
const allowanceSigner = ed25519Signer(ed25519Verifier, new Uint8Array(allowanceKey.rawPublicKey()));
const allowancePolicy = contract(0x04);
const allowanceToken = contract(0x09);
const allowanceRuleIds = [1];
const allowanceDigest = authDigest(account, signaturePayload, allowanceRuleIds);
const allowance = {
    ed25519Verifier,
    policy: allowancePolicy,
    token: allowanceToken,
    ruleId: 1,
    limit: '100',
    grantArgsXdr: allowanceGrantArgs({
        token: allowanceToken, signer: allowanceSigner, policy: allowancePolicy, limit: 100n, periodLedgers: 1000,
    }).map((v) => v.toXDR('base64')),
    credentialXdr: authPayload(
        [{ signer: allowanceSigner, sigData: new Uint8Array(allowanceKey.sign(Buffer.from(allowanceDigest))) }],
        allowanceRuleIds,
    ).toXDR('base64'),
};

// The same allowance with a recipient list. The list policy's address sorts
// before the spending limit's (04 01 01... against 04 04 04...), so the account
// accepts this grant only if the SDK orders the policies the way the network
// does. One recipient is a contract, one an account.
const allowlistPolicy = StrKey.encodeContract(Buffer.concat([Buffer.from([0x04]), Buffer.alloc(31, 0x01)]));
const allowlistRecipients = [contract(0x0a), Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x31)).publicKey()];
const allowlist = {
    listPolicy: allowlistPolicy,
    recipients: allowlistRecipients,
    grantArgsXdr: allowanceGrantArgs({
        token: allowanceToken, signer: allowanceSigner, policy: allowancePolicy, limit: 100n, periodLedgers: 1000,
        recipients: { policy: allowlistPolicy, addresses: allowlistRecipients },
    }).map((v) => v.toXDR('base64')),
};

const out = {
    note: 'Generated by sdk/scripts/v2-interop-fixture.ts. Do not edit by hand.',
    networkId: hex(sha256(new TextEncoder().encode(networkPassphrase))),
    factory,
    webauthnVerifier,
    mldsaVerifier,
    passkeyPublicKey: hex(passkeyPublicKey),
    quantumPublicKey: hex(quantum.publicKey),
    account,
    signaturePayload: hex(signaturePayload),
    digest: hex(digest),
    credentialXdr: credential.toXDR('base64'),
    allowance,
    allowlist,
    private: {
        prfOutput: hex(new Uint8Array(32).fill(0x2a)),
        ed25519Verifier,
        ed25519PublicKey: hex(privateKeys.ed25519PublicKey),
        quantumPublicKey: hex(privateKeys.quantumPublicKey),
        account: privateAccount,
        digest: hex(privateDigest),
        credentialXdr: privateCredential.toXDR('base64'),
    },
};
const path = join(process.cwd(), '..', 'contracts-v2', 'tests', 'fixtures', 'interop.json');
writeFileSync(path, JSON.stringify(out, null, 2) + '\n');
console.log('wrote', path, 'account', account);
}

void main();
