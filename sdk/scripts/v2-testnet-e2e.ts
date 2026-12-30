/**
 * End-to-end run of the v2 wallet on a live network (testnet by default).
 *
 *   VEIL_V2_FACTORY=C... VEIL_V2_WEBAUTHN=C... VEIL_V2_ED25519=C... VEIL_V2_MLDSA=C... \
 *     npm run v2:e2e                    (from sdk/)
 *
 * With VEIL_V2_SPENDING_LIMIT set it also runs an allowance, and with
 * VEIL_V2_RECIPIENT_ALLOWLIST set as well, an allowance that may pay listed
 * recipients only. Two payments that one refuses are sent all the same, so that
 * the ledger shows the refusals.
 *
 * It creates one main account (passkey + ML-DSA-65) and one private account
 * (per-account Ed25519 + ML-DSA-65), funds each, and has each pay a third
 * party. Every transaction is submitted and paid for by a throwaway "relayer"
 * account that owns neither wallet, which is how a private account must run:
 * it never has a G account of its own.
 *
 * The passkey here is a software P-256 key and the PRF output is random bytes:
 * this proves the contracts and the SDK on a real network, not a phone.
 * Nothing secret is printed, and nothing here is reused.
 */
import { createECDH, createHash, createPrivateKey, randomBytes, sign as nodeSign } from 'node:crypto';

import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import {
    Address, Asset, BASE_FEE, Keypair, Networks, Operation, SorobanDataBuilder, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';

import { assembleCall, signCall } from '../src/testnetFees';
import {
    LEDGERS_PER_DAY, allowanceGrantArgs, allowanceRecipientArgs, deriveQuantumSeedFromPrf, ed25519Signer, nobleMlDsa65, passkeySigner, predictAccountAddress, privateAccountKeys,
    privateAccountSigners, quantumKeyFromSeed, quantumSigner, signAllowanceAuthEntry, signHybridAuthEntry, signPrivateAuthEntry, signerToScVal,
    type ExternalSigner,
} from '../src/v2';

const env = (k: string) => {
    const v = process.env[k];
    if (!v) throw new Error(`Set ${k}.`);
    return v;
};
const rpcUrl = process.env.VEIL_RPC_URL ?? 'https://soroban-testnet.stellar.org';
const networkPassphrase = process.env.VEIL_NETWORK_PASSPHRASE ?? Networks.TESTNET;
if (networkPassphrase === Networks.PUBLIC) throw new Error('This script is for test networks only.');
const factory = env('VEIL_V2_FACTORY');
const webauthnVerifier = env('VEIL_V2_WEBAUTHN');
const ed25519Verifier = env('VEIL_V2_ED25519');
/** Optional: with it set, the run also grants, uses, exceeds and revokes an allowance. */
const spendingLimitPolicy = process.env.VEIL_V2_SPENDING_LIMIT;
/** Optional, with VEIL_V2_SPENDING_LIMIT: an allowance that may pay listed recipients only. */
const recipientAllowlistPolicy = process.env.VEIL_V2_RECIPIENT_ALLOWLIST;
const mldsaVerifier = env('VEIL_V2_MLDSA');

const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') });
const mlDsa = nobleMlDsa65(ml_dsa65);
const xlm = Asset.native().contractId(networkPassphrase);
const sha256 = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
const stroops = (n: number) => nativeToScVal(BigInt(Math.round(n * 1e7)), { type: 'i128' });

type Receipt = { hash: string; feeXlm: number; instructions: number; txBytes: number };
type AuthSigner = (entry: xdr.SorobanAuthorizationEntry, expiration: number) => Promise<xdr.SorobanAuthorizationEntry>;

async function friendbot(address: string): Promise<void> {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${address}`);
    if (!res.ok) throw new Error(`Friendbot refused: ${res.status}`);
}

/** Submit one contract call from `relayer`. Wallet entries are signed by `signAuth`. */
async function invoke(
    relayer: Keypair,
    call: { contract: string; fn: string; args: xdr.ScVal[] },
    signAuth?: AuthSigner,
): Promise<Receipt & { returnValue?: xdr.ScVal }> {
    const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
        new TransactionBuilder(await server.getAccount(relayer.publicKey()), { fee: BASE_FEE, networkPassphrase })
            .addOperation(Operation.invokeContractFunction({ contract: call.contract, function: call.fn, args: call.args, auth }))
            .setTimeout(120)
            .build();

    let tx = await build();
    let sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`Simulation failed: ${sim.error}`);

    const entries = sim.result?.auth ?? [];
    const isWallet = (e: xdr.SorobanAuthorizationEntry) =>
        e.credentials().switch().value === xdr.SorobanCredentialsType.sorobanCredentialsAddress().value;
    if (signAuth && entries.some(isWallet)) {
        const expiration = sim.latestLedger + 200;
        const signed = await Promise.all(entries.map((e) => (isWallet(e) ? signAuth(e, expiration) : e)));
        // Simulate again with the real signatures, so the footprint and the
        // budget include what the account's own check costs.
        tx = await build(signed);
        sim = await server.simulateTransaction(tx);
        if (rpc.Api.isSimulationError(sim)) throw new Error(`Simulation with signatures failed: ${sim.error}`);
    }

    const prepared = signCall(assembleCall(tx, sim), relayer);
    const sent = await server.sendTransaction(prepared);
    if (sent.status !== 'PENDING') throw new Error(`Not accepted: ${sent.status} ${sent.errorResult?.toXDR('base64') ?? ''}`);
    const done = await server.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 1000 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Transaction ${sent.hash} ended as ${done.status}`);
    return {
        hash: sent.hash,
        feeXlm: Number(done.resultXdr.feeCharged().toString()) / 1e7,
        instructions: sim.transactionData.build().resources().instructions(),
        txBytes: prepared.toEnvelope().toXDR().length,
        returnValue: done.returnValue,
    };
}

/** True when `run` fails: the network refused what it tried. */
async function refused(run: () => Promise<unknown>): Promise<boolean> {
    try {
        await run();
        return false;
    } catch {
        return true;
    }
}

type Call = { contract: string; fn: string; args: xdr.ScVal[] };

/**
 * Sends a call that the wallet refuses, which `invoke` never does: its simulation
 * fails first. Returns the hash of the transaction that failed on the ledger.
 * `allowed` is a call of the same kind that the wallet lets through. What that one
 * reads and writes, and costs, is what the refused one needs to reach the wallet's rules.
 */
async function sendRefused(relayer: Keypair, call: Call, allowed: Call, signAuth: AuthSigner): Promise<string> {
    const simulate = async ({ contract, fn, args }: Call) => {
        const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
            new TransactionBuilder(await server.getAccount(relayer.publicKey()), { fee: BASE_FEE, networkPassphrase })
                .addOperation(Operation.invokeContractFunction({ contract, function: fn, args, auth }))
                .setTimeout(120)
                .build();
        const unsigned = await server.simulateTransaction(await build());
        if (rpc.Api.isSimulationError(unsigned)) throw new Error(`Simulation failed: ${unsigned.error}`);
        const tx = await build(await Promise.all((unsigned.result?.auth ?? []).map((e) => signAuth(e, unsigned.latestLedger + 200))));
        return { unsigned, tx, signed: await server.simulateTransaction(tx) };
    };
    const [like, wanted] = [await simulate(allowed), await simulate(call)];
    if (rpc.Api.isSimulationError(like.signed)) throw new Error(`The allowed call failed: ${like.signed.error}`);
    if (!rpc.Api.isSimulationError(wanted.signed)) throw new Error('The wallet did not refuse this call.');

    const [a, b] = [like.signed.transactionData, wanted.unsigned.transactionData];
    const seen = new Set<string>();
    const once = (keys: xdr.LedgerKey[]) =>
        keys.filter((key) => !seen.has(key.toXDR('base64')) && seen.add(key.toXDR('base64')));
    const readWrite = once([...a.getReadWrite(), ...b.getReadWrite()]);
    const readOnly = once([...a.getReadOnly(), ...b.getReadOnly()]);
    const cost = a.build().resources();
    const transactionData = new SorobanDataBuilder(a.build())
        .setFootprint(readOnly, readWrite)
        .setResources(Math.ceil(cost.instructions() * 1.3), cost.diskReadBytes() + 2_000, cost.writeBytes() + 2_000);
    const sent = await server.sendTransaction(signCall(assembleCall(wanted.tx, { ...like.signed, transactionData }), relayer));
    if (sent.status !== 'PENDING') throw new Error(`Not accepted: ${sent.status} ${sent.errorResult?.toXDR('base64') ?? ''}`);
    const done = await server.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 1000 });
    if (done.status !== rpc.Api.GetTransactionStatus.FAILED) throw new Error(`Transaction ${sent.hash} ended as ${done.status}, not refused.`);
    return sent.hash;
}

async function read(relayer: Keypair, contract: string, fn: string, args: xdr.ScVal[]): Promise<unknown> {
    const tx = new TransactionBuilder(await server.getAccount(relayer.publicKey()), { fee: BASE_FEE, networkPassphrase })
        .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
        .setTimeout(60)
        .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`Read failed: ${sim.error}`);
    return scValToNative(sim.result!.retval);
}

const balance = async (relayer: Keypair, who: string) =>
    Number(await read(relayer, xlm, 'balance', [Address.fromString(who).toScVal()])) / 1e7;

const deployArgs = (signers: ExternalSigner[]) => [
    xdr.ScVal.scvVec(signers.map(signerToScVal)),
    xdr.ScVal.scvMap([]),
    nativeToScVal(0, { type: 'u32' }),
];

/** A software stand-in for a platform passkey: P-256, WebAuthn-shaped assertions. */
function softwarePasskey() {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const publicKey = new Uint8Array(ecdh.getPublicKey());
    const key = createPrivateKey({
        format: 'jwk',
        key: {
            kty: 'EC', crv: 'P-256',
            d: ecdh.getPrivateKey().toString('base64url'),
            x: Buffer.from(publicKey.slice(1, 33)).toString('base64url'),
            y: Buffer.from(publicKey.slice(33)).toString('base64url'),
        },
    });
    const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
    return {
        publicKey,
        assert(digest: Uint8Array) {
            const clientDataJSON = new TextEncoder().encode(JSON.stringify({
                type: 'webauthn.get', challenge: Buffer.from(digest).toString('base64url'),
                origin: 'https://app.useveilapp.xyz', crossOrigin: false,
            }));
            const authenticatorData = new Uint8Array([...sha256(new TextEncoder().encode('app.useveilapp.xyz')), 0x05, 0, 0, 0, 0]);
            const raw = new Uint8Array(nodeSign('sha256', new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]), { key, dsaEncoding: 'ieee-p1363' }));
            let s = BigInt('0x' + Buffer.from(raw.slice(32)).toString('hex'));
            if (s > N / 2n) s = N - s;
            const signature = new Uint8Array([...raw.slice(0, 32), ...Buffer.from(s.toString(16).padStart(64, '0'), 'hex')]);
            return { authenticatorData, clientDataJSON, signature };
        },
    };
}

async function main(): Promise<void> {
    let allowanceOk = true;
    let allowancePaidXlm = 0;
    let listOk = true;
    let listPaidMerchantXlm = 0;
    const relayer = Keypair.random();
    const merchant = Keypair.random();
    await Promise.all([friendbot(relayer.publicKey()), friendbot(merchant.publicKey())]);
    const report: Record<string, unknown> = { network: networkPassphrase, factory, relayer: relayer.publicKey() };

    // ---- Main account: passkey + ML-DSA-65 ----
    const passkey = softwarePasskey();
    const quantum = quantumKeyFromSeed(mlDsa, await deriveQuantumSeedFromPrf(new Uint8Array(randomBytes(32))));
    const mainSigners = [passkeySigner(webauthnVerifier, passkey.publicKey), quantumSigner(mldsaVerifier, quantum.publicKey)];
    const main = predictAccountAddress({ networkPassphrase, factory, signers: mainSigners });
    const mainDeploy = await invoke(relayer, { contract: factory, fn: 'deploy', args: deployArgs(mainSigners) });
    const mainDeployed = Address.fromScVal(mainDeploy.returnValue!).toString();
    if (mainDeployed !== main) throw new Error('The factory deployed the main account somewhere the SDK did not predict.');
    await invoke(relayer, { contract: xlm, fn: 'transfer', args: [Address.fromString(relayer.publicKey()).toScVal(), Address.fromString(main).toScVal(), stroops(50)] });

    const signMain: AuthSigner = (entry, expiration) =>
        signHybridAuthEntry(entry, {
            networkPassphrase, account: main, signatureExpirationLedger: expiration,
            signers: { webauthnVerifier, mldsaVerifier, passkeyPublicKey: passkey.publicKey, quantumPublicKey: quantum.publicKey },
            sign: async (digest) => ({ passkey: passkey.assert(digest), quantumSignature: quantum.sign(digest) }),
        });
    const pay = (from: string) => ({ contract: xlm, fn: 'transfer', args: [Address.fromString(from).toScVal(), Address.fromString(merchant.publicKey()).toScVal(), stroops(10)] });
    const mainPay = await invoke(relayer, pay(main), signMain);

    // The same payment signed with somebody else's quantum key must not pass.
    const stranger = quantumKeyFromSeed(mlDsa, new Uint8Array(randomBytes(32)));
    let wrongKeyRefused = false;
    try {
        await invoke(relayer, pay(main), (entry, expiration) =>
            signHybridAuthEntry(entry, {
                networkPassphrase, account: main, signatureExpirationLedger: expiration,
                signers: { webauthnVerifier, mldsaVerifier, passkeyPublicKey: passkey.publicKey, quantumPublicKey: stranger.publicKey },
                sign: async (digest) => ({ passkey: passkey.assert(digest), quantumSignature: stranger.sign(digest) }),
            }));
    } catch {
        wrongKeyRefused = true;
    }
    report.main = { account: main, deploy: mainDeploy.hash, deployFeeXlm: mainDeploy.feeXlm, pay: mainPay.hash, payFeeXlm: mainPay.feeXlm, payInstructions: mainPay.instructions, payTxBytes: mainPay.txBytes, balanceXlm: await balance(relayer, main), wrongKeyRefused };

    // ---- Allowance: one limited key, 15 XLM per day, on the main account ----
    if (spendingLimitPolicy) {
        const helper = Keypair.random();
        const helperSigner = ed25519Signer(ed25519Verifier, new Uint8Array(helper.rawPublicKey()));
        const grantArgs = allowanceGrantArgs({ token: xlm, signer: helperSigner, policy: spendingLimitPolicy, limit: 150_000_000n, periodLedgers: 17_280, name: 'assistant' });
        const grant = await invoke(relayer, { contract: main, fn: 'add_context_rule', args: grantArgs }, signMain);
        const ruleId = (scValToNative(grant.returnValue!) as { id: number }).id;
        const signHelper: AuthSigner = (entry, expiration) =>
            signAllowanceAuthEntry(entry, {
                networkPassphrase, account: main, signatureExpirationLedger: expiration, ruleId, signer: helperSigner,
                sign: (digest) => new Uint8Array(helper.sign(Buffer.from(digest))),
            });
        const within = await invoke(relayer, pay(main), signHelper);
        let overLimitRefused = false;
        try {
            await invoke(relayer, pay(main), signHelper);
        } catch {
            overLimitRefused = true;
        }
        // The helper key must not be able to widen its own powers.
        let selfGrantRefused = false;
        try {
            await invoke(relayer, { contract: main, fn: 'add_context_rule', args: grantArgs }, signHelper);
        } catch {
            selfGrantRefused = true;
        }
        // The owner is not limited, and takes the allowance away.
        const ownerPay = await invoke(relayer, pay(main), signMain);
        const revoke = await invoke(relayer, { contract: main, fn: 'remove_context_rule', args: [nativeToScVal(ruleId, { type: 'u32' })] }, signMain);
        let afterRevokeRefused = false;
        try {
            await invoke(relayer, { contract: xlm, fn: 'transfer', args: [Address.fromString(main).toScVal(), Address.fromString(merchant.publicKey()).toScVal(), stroops(1)] }, signHelper);
        } catch {
            afterRevokeRefused = true;
        }
        report.allowance = {
            ruleId, limitXlm: 15, grant: grant.hash, grantFeeXlm: grant.feeXlm,
            pay: within.hash, payFeeXlm: within.feeXlm, payInstructions: within.instructions, payTxBytes: within.txBytes,
            overLimitRefused, selfGrantRefused, ownerPay: ownerPay.hash, revoke: revoke.hash, revokeFeeXlm: revoke.feeXlm, afterRevokeRefused,
        };
        allowanceOk = overLimitRefused && selfGrantRefused && afterRevokeRefused;
        allowancePaidXlm = 20;
    }

    // ---- Allowance with a recipient list: 15 XLM a day, to listed recipients only ----
    if (spendingLimitPolicy && recipientAllowlistPolicy) {
        const helper = Keypair.random();
        const helperSigner = ed25519Signer(ed25519Verifier, new Uint8Array(helper.rawPublicKey()));
        const cafe = Keypair.random();
        await friendbot(cafe.publicKey());
        const grant = await invoke(relayer, {
            contract: main, fn: 'add_context_rule', args: allowanceGrantArgs({
                token: xlm, signer: helperSigner, policy: spendingLimitPolicy, limit: 150_000_000n, periodLedgers: LEDGERS_PER_DAY, name: 'shopping',
                recipients: { policy: recipientAllowlistPolicy, addresses: [merchant.publicKey()] },
            }),
        }, signMain);
        const ruleId = (scValToNative(grant.returnValue!) as { id: number }).id;
        const signHelper: AuthSigner = (entry, expiration) =>
            signAllowanceAuthEntry(entry, {
                networkPassphrase, account: main, signatureExpirationLedger: expiration, ruleId, signer: helperSigner,
                sign: (digest) => new Uint8Array(helper.sign(Buffer.from(digest))),
            });
        const payTo = (to: string, amount: number) => ({
            contract: xlm, fn: 'transfer', args: [Address.fromString(main).toScVal(), Address.fromString(to).toScVal(), stroops(amount)],
        });
        const listed = await invoke(relayer, payTo(merchant.publicKey(), 5), signHelper);
        const unlistedRefused = await refused(() => invoke(relayer, payTo(cafe.publicKey(), 5), signHelper));
        // Both refusals once more, on the ledger: a recipient off the list, and more than is left of the day's 15.
        const unlistedOnLedger = await sendRefused(relayer, payTo(cafe.publicKey(), 5), payTo(merchant.publicKey(), 5), signHelper);
        const overLimitOnLedger = await sendRefused(relayer, payTo(merchant.publicKey(), 11), payTo(merchant.publicKey(), 5), signHelper);
        // The helper must not be able to put the cafe on its own list.
        const addArgs = allowanceRecipientArgs({ recipient: cafe.publicKey(), ruleId, account: main });
        const selfAddRefused = await refused(() => invoke(relayer, { contract: recipientAllowlistPolicy, fn: 'add_recipient', args: addArgs }, signHelper));
        // The owner adds it, and then the helper can pay it.
        const ownerAdd = await invoke(relayer, { contract: recipientAllowlistPolicy, fn: 'add_recipient', args: addArgs }, signMain);
        const cafePay = await invoke(relayer, payTo(cafe.publicKey(), 5), signHelper);
        const recipients = await read(relayer, recipientAllowlistPolicy, 'get_recipients', [nativeToScVal(ruleId, { type: 'u32' }), Address.fromString(main).toScVal()]) as string[];
        const revoke = await invoke(relayer, { contract: main, fn: 'remove_context_rule', args: [nativeToScVal(ruleId, { type: 'u32' })] }, signMain);
        const cafeGotXlm = (await balance(relayer, cafe.publicKey())) - 10000;
        report.recipientList = {
            ruleId, grant: grant.hash, grantFeeXlm: grant.feeXlm,
            pay: listed.hash, payFeeXlm: listed.feeXlm, payInstructions: listed.instructions, payTxBytes: listed.txBytes,
            unlistedRefused, unlistedOnLedger, overLimitOnLedger, selfAddRefused, ownerAdd: ownerAdd.hash, ownerAddFeeXlm: ownerAdd.feeXlm,
            payAfterAdd: cafePay.hash, recipientsAfterAdd: recipients, revoke: revoke.hash, cafeGotXlm,
        };
        listOk = unlistedRefused && selfAddRefused && cafeGotXlm === 5
            && recipients.length === 2 && recipients.includes(merchant.publicKey()) && recipients.includes(cafe.publicKey());
        listPaidMerchantXlm = 5;
    }

    // ---- Private account: its own Ed25519 + ML-DSA-65, no G account ----
    const verifiers = { ed25519Verifier, mldsaVerifier };
    const keys = await privateAccountKeys(mlDsa, new Uint8Array(randomBytes(32)));
    const privateSigners = privateAccountSigners(verifiers, keys);
    const priv = predictAccountAddress({ networkPassphrase, factory, signers: privateSigners });
    const privDeploy = await invoke(relayer, { contract: factory, fn: 'deploy', args: deployArgs(privateSigners) });
    if (Address.fromScVal(privDeploy.returnValue!).toString() !== priv) throw new Error('The factory deployed the private account somewhere the SDK did not predict.');
    await invoke(relayer, { contract: xlm, fn: 'transfer', args: [Address.fromString(relayer.publicKey()).toScVal(), Address.fromString(priv).toScVal(), stroops(50)] });
    const privPay = await invoke(relayer, pay(priv), async (entry, expiration) =>
        signPrivateAuthEntry(entry, { networkPassphrase, account: priv, signatureExpirationLedger: expiration, verifiers, keys }));
    keys.destroy();
    quantum.destroy();
    report.private = { account: priv, deploy: privDeploy.hash, deployFeeXlm: privDeploy.feeXlm, pay: privPay.hash, payFeeXlm: privPay.feeXlm, payInstructions: privPay.instructions, payTxBytes: privPay.txBytes, balanceXlm: await balance(relayer, priv) };

    // ---- What the ledger shows about the two accounts ----
    const stored = async (account: string) => {
        const rule = (await read(relayer, account, 'get_context_rule', [nativeToScVal(0, { type: 'u32' })])) as { signers: unknown[][] };
        return rule.signers.map((s) => Buffer.from(s[2] as Uint8Array).toString('hex'));
    };
    const [a, b] = [await stored(main), await stored(priv)];
    report.storedSignerDataInCommon = a.filter((x) => b.includes(x)).length;
    report.merchantReceivedXlm = (await balance(relayer, merchant.publicKey())) - 10000;

    console.log(JSON.stringify(report, null, 2));
    const ok = report.storedSignerDataInCommon === 0 && wrongKeyRefused && allowanceOk && listOk
        && report.merchantReceivedXlm === 20 + allowancePaidXlm + listPaidMerchantXlm;
    if (!ok) throw new Error('End-to-end checks did not all pass.');
    console.log('OK');
}

main().catch((e) => {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
});
