/**
 * Testnet check for #1567: passkey-gated SDK calls simulate again after the
 * passkey signs, so the transaction they submit has the resources the wallet's
 * `__check_auth` needs.
 *
 * Before the fix, sendPayment assembled its transaction from a recording-mode
 * simulation made before the passkey signed, and failed on chain with
 * invokeHostFunctionResourceLimitExceeded (testnet 9e406ce2…, 49714520…).
 *
 * Runs the real SDK code from sdk/src (InvisibleWalletCore) against Stellar
 * testnet and prints the transaction hashes:
 *   1. deploy a wallet for a fresh passkey;
 *   2. fund the wallet contract with testnet XLM (plain SAC transfer);
 *   3. sendPayment: 10 XLM out of the wallet, authorised by the passkey;
 *   4. approve: an allowance from the wallet, authorised by the passkey;
 *   5. setGuardian, authorised by the passkey.
 * Each of 3–5 is checked on chain: successful, and the recipient's balance or
 * the allowance read back afterwards.
 *
 * There is no browser here, so the passkey is a software P-256 key: the SDK's
 * webAuthnProvider is swapped for one that signs exactly what a platform
 * authenticator would (rpIdHash | flags UP+UV | signCount, and clientDataJSON
 * with type webauthn.get, the challenge and the origin). The wallet contract
 * verifies that signature with secp256r1 like any other passkey.
 *
 * The fee payer is passed as a TransactionSigner object, the shape the SDK takes
 * both today and after #1312.
 *
 * Usage (testnet only, keys are random and funded by friendbot):
 *   cd sdk && NODE_PATH=node_modules npx ts-node --transpile-only ../scripts/spikes/passkey-resimulate-testnet.ts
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
import type { TransactionSigner } from '../../sdk/src/signer';
import { webAuthnProvider } from '../../sdk/src/webauthn';

const RPC_URL = 'https://soroban-testnet.stellar.org';
const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const PASSPHRASE = Networks.TESTNET;
// The testnet factory the web wallet uses (frontend/wallet/lib/network.ts).
const FACTORY = 'CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA';
const RP_ID = 'veil-resimulate-spike.test';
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
    const r = await fetch(`${HORIZON_URL}/accounts/${account}/transactions?order=desc&limit=1&include_failed=true`);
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

function keypairSigner(kp: Keypair): TransactionSigner {
    return {
        publicKey: kp.publicKey(),
        signTransaction: (txXdr, { networkPassphrase }) => {
            const tx = TransactionBuilder.fromXDR(txXdr, networkPassphrase);
            tx.sign(kp);
            return tx.toXDR();
        },
    };
}

async function txOnChain(hash: string): Promise<{ successful: boolean; fee_charged: string }> {
    const r = await fetch(`${HORIZON_URL}/transactions/${hash}`);
    if (!r.ok) throw new Error(`horizon ${hash}: ${r.status}`);
    return r.json() as Promise<{ successful: boolean; fee_charged: string }>;
}

async function xlmBalance(account: string): Promise<string> {
    const r = await fetch(`${HORIZON_URL}/accounts/${account}`);
    const j = await r.json() as { balances: { asset_type: string; balance: string }[] };
    return j.balances.find((b) => b.asset_type === 'native')!.balance;
}

const link = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;

// ── run ─────────────────────────────────────────────────────────────────────
async function main() {
    const feePayer = Keypair.random();
    const recipient = Keypair.random();
    const spender = Keypair.random();
    await Promise.all([friendbot(feePayer), friendbot(recipient)]);
    console.log('fee payer', feePayer.publicKey());
    console.log('recipient', recipient.publicKey());

    const storage = memoryStorage();
    const base = { factoryAddress: FACTORY, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, rpId: RP_ID, origin: ORIGIN, storage };
    const payer = keypairSigner(feePayer);
    const xlm = Asset.native().contractId(PASSPHRASE);

    // 1. Deploy.
    const creator = new InvisibleWalletCore(base);
    const { walletAddress } = await creator.register('resimulate-spike');
    console.log('wallet   ', walletAddress);
    const dep = await creator.deploy(payer);
    if (dep.alreadyDeployed) throw new Error('wallet unexpectedly already deployed');
    const deployTx = await latestTxOf(feePayer.publicKey());
    if (!deployTx.successful) throw new Error(`deploy tx ${deployTx.hash} failed`);
    console.log(`1. deploy               ${deployTx.hash}`);

    // 2. Fund the wallet contract.
    const fundHash = await sacTransfer(feePayer, walletAddress, 50_0000000n);
    console.log(`2. fund wallet (50 XLM) ${fundHash}`);

    const wallet = new InvisibleWalletCore(base); // same storage: same wallet
    wallet.hydrate(); // restore the address register() stored, as the framework adapters do on mount

    // 3. Send, authorised by the passkey.
    const before = await xlmBalance(recipient.publicKey());
    const sent = await wallet.sendPayment(payer, recipient.publicKey(), 10_0000000n);
    const sendTx = await txOnChain(sent.transactionHash);
    const after = await xlmBalance(recipient.publicKey());
    if (!sendTx.successful) throw new Error(`send ${sent.transactionHash} failed on chain`);
    if (Number(after) - Number(before) !== 10) throw new Error(`recipient balance ${before} -> ${after}, expected +10`);
    console.log(`3. sendPayment (10 XLM) ${sent.transactionHash}  recipient ${before} -> ${after} XLM`);

    // 4. Approve an allowance, authorised by the passkey, then read it back.
    await wallet.approve(payer, spender.publicKey(), xlm, 5_0000000n);
    const approveTx = await latestTxOf(feePayer.publicKey());
    if (!approveTx.successful) throw new Error(`approve ${approveTx.hash} failed on chain`);
    const allowance = await wallet.getAllowance(spender.publicKey(), xlm);
    if (!allowance || allowance.amount !== 5_0000000) throw new Error(`allowance read back as ${JSON.stringify(allowance)}`);
    console.log(`4. approve (5 XLM)      ${approveTx.hash}  allowance read back: ${allowance.amount} stroops`);

    // 5. Set a guardian, authorised by the passkey.
    await wallet.setGuardian(payer, Keypair.random().publicKey());
    const guardianTx = await latestTxOf(feePayer.publicKey());
    if (!guardianTx.successful) throw new Error(`setGuardian ${guardianTx.hash} failed on chain`);
    console.log(`5. setGuardian          ${guardianTx.hash}`);

    console.log('\n' + [deployTx.hash, fundHash, sent.transactionHash, approveTx.hash, guardianTx.hash].map(link).join('\n'));
}

main().catch((e) => {
    console.error('FAILED:', e instanceof Error ? e.stack : e);
    process.exit(1);
});
