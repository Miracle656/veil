/**
 * Testnet check for #1312: the SDK's signing paths work with a TransactionSigner
 * once the secret-string and Keypair overloads are gone.
 *
 * Runs the real SDK code from sdk/src (InvisibleWalletCore) against Stellar
 * testnet and prints the transaction hashes:
 *   1. sponsored creation: deploy(createKeypairSigner(feePayer)) with
 *      WalletConfig.sponsorSigner set, so the deploy goes out fee-bumped by the
 *      sponsor;
 *   2. funding the new wallet contract with testnet XLM (plain SAC transfer);
 *   3. send: sendPayment(createKeypairSigner(feePayer), recipient, 10 XLM),
 *      authorised by the passkey.
 * It also checks that a secret string and a Keypair are refused before anything
 * is built (deploy rethrows the SDK's TypeError as a plain Error, same message).
 *
 * There is no browser here, so the passkey is a software P-256 key: the SDK's
 * webAuthnProvider is swapped for one that signs exactly what a platform
 * authenticator would (rpIdHash | flags UP+UV | signCount, and clientDataJSON
 * with type webauthn.get, the challenge and the origin). The wallet contract
 * verifies that signature with secp256r1 like any other passkey.
 *
 * Step 3 currently FAILS, on main as well as on this branch, with
 * invokeHostFunctionResourceLimitExceeded. sendPayment simulates before the
 * passkey signs and submits without simulating again, so the resources do not
 * cover verifying the passkey signature. That is a separate, existing SDK bug,
 * not part of #1312. The apps' own send paths do not use sendPayment.
 *
 * Swap is not covered: no SDK function swaps. The apps swap with their own
 * code and reach the SDK only through deploy, which step 1 covers.
 *
 * Usage (testnet only, keys are random and funded by friendbot):
 *   cd sdk && NODE_PATH=node_modules npx ts-node --transpile-only ../scripts/spikes/signer-testnet.ts
 */

import { createHash, generateKeyPairSync, sign as nodeSign, randomBytes } from 'crypto';
import {
    Address,
    Asset,
    BASE_FEE,
    Contract,
    Keypair,
    Networks,
    TransactionBuilder,
    nativeToScVal,
    rpc as SorobanRpc,
} from '@stellar/stellar-sdk';

import { InvisibleWalletCore, type StorageAdapter } from '../../sdk/src/core';
import { createKeypairSigner } from '../../sdk/src/signer';
import { webAuthnProvider } from '../../sdk/src/webauthn';

const RPC_URL = 'https://soroban-testnet.stellar.org';
const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const PASSPHRASE = Networks.TESTNET;
// The testnet factory the web wallet uses (frontend/wallet/lib/network.ts).
const FACTORY = 'CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA';
const RP_ID = 'veil-signer-spike.test';
const ORIGIN = `https://${RP_ID}`;

const P256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest();

// ── software passkey ────────────────────────────────────────────────────────
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
const PUBLIC_KEY_BYTES = new Uint8Array(Buffer.concat([
    Buffer.from([0x04]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url'),
]));
const CREDENTIAL_ID = b64url(randomBytes(16));

function signP256LowS(data: Uint8Array): Uint8Array {
    const raw = nodeSign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
    let s = BigInt('0x' + raw.subarray(32).toString('hex'));
    if (s > P256_N / 2n) s = P256_N - s; // Soroban's secp256r1 verify wants low-S
    return new Uint8Array(Buffer.concat([raw.subarray(0, 32), Buffer.from(s.toString(16).padStart(64, '0'), 'hex')]));
}

webAuthnProvider.create = async () => ({
    credentialId: CREDENTIAL_ID,
    publicKeyBytes: PUBLIC_KEY_BYTES,
    attestationObject: new Uint8Array(),
    clientDataJSON: new Uint8Array(),
});
webAuthnProvider.authenticate = async ({ challenge, rpId }) => {
    const authData = new Uint8Array(Buffer.concat([sha256(Buffer.from(rpId ?? RP_ID)), Buffer.from([0x05, 0, 0, 0, 0])]));
    const clientDataJSON = new Uint8Array(Buffer.from(
        `{"type":"webauthn.get","challenge":"${b64url(challenge)}","origin":"${ORIGIN}","crossOrigin":false}`,
    ));
    const signature = signP256LowS(Buffer.concat([authData, sha256(clientDataJSON)]));
    return { authData, clientDataJSON, signature, publicKeyBytes: null };
};

// ── helpers ─────────────────────────────────────────────────────────────────
function memoryStorage(): StorageAdapter {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

async function friendbot(kp: Keypair) {
    const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
    if (!r.ok) throw new Error(`friendbot ${kp.publicKey()}: ${r.status}`);
}

async function latestTxOf(account: string): Promise<{ hash: string; fee_account: string; source_account: string; successful: boolean }> {
    const r = await fetch(`${HORIZON_URL}/accounts/${account}/transactions?order=desc&limit=1`);
    const j = await r.json() as { _embedded: { records: any[] } };
    return j._embedded.records[0];
}

async function sacTransfer(from: Keypair, to: string, stroops: bigint): Promise<string> {
    const server = new SorobanRpc.Server(RPC_URL);
    const sac = new Contract(Asset.native().contractId(PASSPHRASE));
    const tx = new TransactionBuilder(await server.getAccount(from.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
        .addOperation(sac.call('transfer',
            new Address(from.publicKey()).toScVal(), new Address(to).toScVal(), nativeToScVal(stroops, { type: 'i128' })))
        .setTimeout(60).build();
    const prepared = await server.prepareTransaction(tx);
    prepared.sign(from);
    const sent = await server.sendTransaction(prepared);
    if (sent.status === 'ERROR') throw new Error(`transfer rejected: ${JSON.stringify(sent.errorResult)}`);
    const done = await server.pollTransaction(sent.hash, { attempts: 30 });
    if (done.status !== 'SUCCESS') throw new Error(`transfer ${sent.hash}: ${done.status}`);
    return sent.hash;
}

const link = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;

// ── run ─────────────────────────────────────────────────────────────────────
async function main() {
    const feePayer = Keypair.random();
    const sponsor = Keypair.random();
    const recipient = Keypair.random();
    await Promise.all([friendbot(feePayer), friendbot(sponsor), friendbot(recipient)]);
    console.log('fee payer', feePayer.publicKey());
    console.log('sponsor  ', sponsor.publicKey());
    console.log('recipient', recipient.publicKey());

    const storage = memoryStorage();
    const base = { factoryAddress: FACTORY, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, rpId: RP_ID, origin: ORIGIN, storage };

    // 0. The removed shapes are refused before anything is built.
    const plain = new InvisibleWalletCore(base);
    for (const [label, bad] of [['secret string', feePayer.secret()], ['Keypair', feePayer]] as const) {
        try {
            await plain.deploy(bad as never, PUBLIC_KEY_BYTES);
            throw new Error(`deploy accepted a ${label}`);
        } catch (e) {
            if (!(e instanceof Error) || !e.message.startsWith('Expected a TransactionSigner')) throw e;
            console.log(`refused a ${label}: "${e.message.slice(0, 60)}..."`);
        }
    }

    // 1. Sponsored creation.
    const sponsored = new InvisibleWalletCore({ ...base, sponsorSigner: createKeypairSigner(sponsor) });
    const { walletAddress } = await sponsored.register('signer-spike');
    console.log('wallet   ', walletAddress);
    const dep = await sponsored.deploy(createKeypairSigner(feePayer));
    if (dep.alreadyDeployed) throw new Error('wallet unexpectedly already deployed');
    const deployTx = await latestTxOf(feePayer.publicKey());
    if (!deployTx.successful || deployTx.fee_account !== sponsor.publicKey()) {
        throw new Error(`deploy tx ${deployTx.hash} not sponsored: fee_account ${deployTx.fee_account}`);
    }
    console.log(`1. sponsored creation  ${deployTx.hash}  (source ${deployTx.source_account}, fee paid by sponsor ${deployTx.fee_account})`);

    // 2. Fund the wallet contract.
    const fundHash = await sacTransfer(feePayer, walletAddress, 50_0000000n);
    console.log(`2. fund wallet (50 XLM) ${fundHash}`);

    // 3. Send from the wallet, authorised by the passkey, fees by the fee payer's signer.
    const unsponsored = new InvisibleWalletCore(base); // same storage: same wallet, no sponsor
    unsponsored.hydrate(); // restore the address register() stored, as the framework adapters do on mount
    const sent = await unsponsored.sendPayment(createKeypairSigner(feePayer), recipient.publicKey(), 10_0000000n);
    if (sent.status !== 'SUCCESS') throw new Error(`send ${sent.transactionHash}: ${sent.status}`);
    console.log(`3. send (10 XLM)       ${sent.transactionHash}`);

    console.log('\n' + [deployTx.hash, fundHash, sent.transactionHash].map(link).join('\n'));
}

main().catch((e) => {
    console.error('FAILED:', e instanceof Error ? e.stack : e);
    process.exit(1);
});
