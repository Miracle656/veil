/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Address, StrKey, hash, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';

import {
    ML_DSA_CONTEXT,
    QUANTUM_PRF_SALT,
    authDigest,
    authPayload,
    compareSigners,
    deriveQuantumSeedFromPrf,
    encodeMlDsaSigData,
    passkeySigner,
    planMigration,
    predictAccountAddress,
    quantumKeyFromSeed,
    quantumSigner,
    runMigration,
    signHybridAuthEntry,
    signaturePayload,
    type MlDsa65,
} from '../v2';
import { FEE_PAYER_PRF_SALT } from '../crypto/prf';

const fixture = JSON.parse(
    readFileSync(join(__dirname, '..', '..', '..', 'contracts-v2', 'tests', 'fixtures', 'interop.json'), 'utf8'),
) as Record<string, string>;
const unhex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));
const contract = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));

/** Stands in for ML-DSA-65: right sizes, records what it was asked to sign. */
function fakeMlDsa(): MlDsa65 & { signed: { message: Uint8Array; context: Uint8Array }[] } {
    const signed: { message: Uint8Array; context: Uint8Array }[] = [];
    return {
        signed,
        keygen: (seed) => ({
            publicKey: new Uint8Array(1952).fill(seed[0]!),
            secretKey: new Uint8Array(4032).fill(seed[0]!),
        }),
        sign: (_sk, message, context) => {
            signed.push({ message, context });
            return new Uint8Array(3309).fill(0xab);
        },
    };
}

describe('v2 encoding', () => {
    const signers = [
        passkeySigner(fixture.webauthnVerifier!, unhex(fixture.passkeyPublicKey!)),
        quantumSigner(fixture.mldsaVerifier!, unhex(fixture.quantumPublicKey!)),
    ];

    it('predicts the address the contract tests deploy to', () => {
        const opts = { networkPassphrase: 'Veil v2 interop fixture', factory: fixture.factory!, signers };
        expect(predictAccountAddress(opts)).toBe(fixture.account);
        // Signer order does not matter; salt and network do.
        expect(predictAccountAddress({ ...opts, signers: [...signers].reverse() })).toBe(fixture.account);
        expect(predictAccountAddress({ ...opts, salt: 1 })).not.toBe(fixture.account);
        expect(predictAccountAddress({ ...opts, networkPassphrase: 'other' })).not.toBe(fixture.account);
    });

    it('computes the digest the account contract computes', () => {
        const digest = authDigest(fixture.account!, unhex(fixture.signaturePayload!), [0]);
        expect(Buffer.from(digest).toString('hex')).toBe(fixture.digest);
        expect(authDigest(contract(9), unhex(fixture.signaturePayload!), [0])).not.toEqual(digest);
        expect(authDigest(fixture.account!, unhex(fixture.signaturePayload!), [1])).not.toEqual(digest);
    });

    it('stores the quantum signer as the SHA-256 of its public key', () => {
        const pk = unhex(fixture.quantumPublicKey!);
        expect(Buffer.from(signers[1]!.keyData)).toEqual(hash(Buffer.from(pk)));
        expect(signers[1]!.keyData).toHaveLength(32);
    });

    it('refuses keys and signatures of the wrong size', () => {
        expect(() => passkeySigner(contract(1), new Uint8Array(64))).toThrow();
        expect(() => passkeySigner(contract(1), new Uint8Array(65))).toThrow(); // not 0x04-prefixed
        expect(() => quantumSigner(contract(2), new Uint8Array(1312))).toThrow(); // ML-DSA-44
        expect(() => encodeMlDsaSigData({ publicKey: new Uint8Array(1952), signature: new Uint8Array(2420) })).toThrow();
    });

    it('orders the signer map as the host does and rejects duplicates', () => {
        const a = { verifier: contract(1), keyData: new Uint8Array([2]) };
        const b = { verifier: contract(1), keyData: new Uint8Array([1, 9]) };
        const c = { verifier: contract(0), keyData: new Uint8Array([9]) };
        expect([a, b, c].sort(compareSigners)).toEqual([c, b, a]);
        const sig = new Uint8Array([1]);
        const map = authPayload([{ signer: a, sigData: sig }, { signer: c, sigData: sig }], [0]);
        const entries = map.map()!.find((e) => e.key().sym().toString() === 'signers')!.val().map()!;
        expect(Address.fromScVal(entries[0]!.key().vec()![1]!).toString()).toBe(contract(0));
        expect(() => authPayload([{ signer: a, sigData: sig }, { signer: a, sigData: sig }], [0])).toThrow();
    });
});

describe('v2 quantum key', () => {
    it('uses its own PRF salt and context', () => {
        expect(Buffer.from(QUANTUM_PRF_SALT)).not.toEqual(Buffer.from(FEE_PAYER_PRF_SALT));
        expect(new TextDecoder().decode(ML_DSA_CONTEXT)).toBe('veil-smart-account/ml-dsa-65/v1');
    });

    it('derives a stable seed that differs per PRF output', async () => {
        const a = await deriveQuantumSeedFromPrf(new Uint8Array(32).fill(1));
        const again = await deriveQuantumSeedFromPrf(new Uint8Array(32).fill(1));
        const b = await deriveQuantumSeedFromPrf(new Uint8Array(32).fill(2));
        expect(a).toHaveLength(32);
        expect(a).toEqual(again);
        expect(a).not.toEqual(b);
        expect(a).not.toEqual(new Uint8Array(32).fill(1));
        await expect(deriveQuantumSeedFromPrf(new Uint8Array(16))).rejects.toThrow();
    });

    it('signs the digest under the fixed context and can be destroyed', () => {
        const impl = fakeMlDsa();
        const key = quantumKeyFromSeed(impl, new Uint8Array(32).fill(3));
        const digest = new Uint8Array(32).fill(7);
        expect(key.sign(digest)).toHaveLength(3309);
        expect(impl.signed[0]!.message).toEqual(digest);
        expect(impl.signed[0]!.context).toEqual(ML_DSA_CONTEXT);
        expect(() => key.sign(new Uint8Array(31))).toThrow();
        key.destroy();
        expect(() => key.sign(digest)).toThrow();
    });

    it('refuses an implementation that is not ML-DSA-65', () => {
        const wrong: MlDsa65 = {
            keygen: () => ({ publicKey: new Uint8Array(1312), secretKey: new Uint8Array(2560) }),
            sign: () => new Uint8Array(2420),
        };
        expect(() => quantumKeyFromSeed(wrong, new Uint8Array(32))).toThrow();
    });
});

describe('signHybridAuthEntry', () => {
    const account = contract(0x33);
    const token = contract(0x44);
    const network = 'Test SDF Network ; September 2015';
    const signersOf = {
        webauthnVerifier: contract(1),
        mldsaVerifier: contract(2),
        passkeyPublicKey: new Uint8Array([4, ...new Uint8Array(64).fill(1)]),
        quantumPublicKey: new Uint8Array(1952).fill(2),
    };
    const invocation = (subs: xdr.SorobanAuthorizedInvocation[] = []) =>
        new xdr.SorobanAuthorizedInvocation({
            function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                new xdr.InvokeContractArgs({
                    contractAddress: Address.fromString(token).toScAddress(),
                    functionName: 'transfer',
                    args: [nativeToScVal(1n, { type: 'i128' })],
                }),
            ),
            subInvocations: subs,
        });
    const entryFor = (inv: xdr.SorobanAuthorizedInvocation) =>
        new xdr.SorobanAuthorizationEntry({
            credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
                new xdr.SorobanAddressCredentials({
                    address: Address.fromString(account).toScAddress(),
                    nonce: xdr.Int64.fromString('42'),
                    signatureExpirationLedger: 0,
                    signature: xdr.ScVal.scvVoid(),
                }),
            ),
            rootInvocation: inv,
        });
    const sign = async (digest: Uint8Array) => ({
        passkey: {
            authenticatorData: new Uint8Array(37),
            clientDataJSON: new TextEncoder().encode(Buffer.from(digest).toString('base64url')),
            signature: new Uint8Array(64).fill(9),
        },
        quantumSignature: new Uint8Array(3309).fill(8),
    });

    it('asks both keys to sign the account digest of the real payload', async () => {
        const entry = entryFor(invocation());
        let seen: Uint8Array | undefined;
        const signed = await signHybridAuthEntry(entry, {
            networkPassphrase: network,
            account,
            signatureExpirationLedger: 1000,
            signers: signersOf,
            sign: async (d) => { seen = d; return sign(d); },
        });
        const payload = signaturePayload(network, xdr.Int64.fromString('42'), 1000, invocation());
        expect(seen).toEqual(authDigest(account, payload, [0]));

        const creds = signed.credentials().address();
        expect(creds.signatureExpirationLedger()).toBe(1000);
        const native = scValToNative(creds.signature()) as { context_rule_ids: number[]; signers: unknown };
        expect(native.context_rule_ids).toEqual([0]);
        expect(creds.signature().map()!.find((e) => e.key().sym().toString() === 'signers')!.val().map()).toHaveLength(2);
        // The input entry is untouched.
        expect(entry.credentials().address().signatureExpirationLedger()).toBe(0);
    });

    it('sends one rule id per invocation in the tree', async () => {
        const entry = entryFor(invocation([invocation(), invocation([invocation()])]));
        const signed = await signHybridAuthEntry(entry, {
            networkPassphrase: network, account, signatureExpirationLedger: 5, signers: signersOf, sign,
        });
        const native = scValToNative(signed.credentials().address().signature()) as { context_rule_ids: number[] };
        expect(native.context_rule_ids).toEqual([0, 0, 0, 0]);
    });

    it('refuses source-account credentials', async () => {
        const entry = new xdr.SorobanAuthorizationEntry({
            credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
            rootInvocation: invocation(),
        });
        await expect(signHybridAuthEntry(entry, {
            networkPassphrase: network, account, signatureExpirationLedger: 5, signers: signersOf, sign,
        })).rejects.toThrow();
    });
});

describe('migration', () => {
    const from = contract(0x10);
    const to = contract(0x20);
    const usdc = { token: contract(0xa1), code: 'USDC', amount: 500n, receivable: true };
    const xlm = { token: contract(0xa2), code: 'XLM', amount: 70n, receivable: true };
    const dust = { token: contract(0xa3), code: 'AQUA', amount: 0n, receivable: true };
    const locked = { token: contract(0xa4), code: 'USDY', amount: 9n, receivable: false };

    it('plans one transfer per non-zero, receivable balance', () => {
        const plan = planMigration({ from, to, balances: [usdc, dust, xlm, locked] });
        expect(plan.steps.map((s) => [s.code, s.amount])).toEqual([['USDC', 500n], ['XLM', 70n]]);
        expect(plan.skipped.map((s) => [s.code, s.reason])).toEqual([['AQUA', 'zero'], ['USDY', 'not-receivable']]);
        expect(plan.steps.every((s) => s.from === from && s.to === to)).toBe(true);
    });

    it('refuses nonsense input', () => {
        expect(() => planMigration({ from, to: from, balances: [] })).toThrow();
        expect(() => planMigration({ from, to, balances: [usdc, usdc] })).toThrow();
        expect(() => planMigration({ from, to, balances: [{ ...usdc, amount: -1n }] })).toThrow();
    });

    it('sends the live balance, stops at a failure, and resumes without sending twice', async () => {
        const plan = planMigration({ from, to, balances: [usdc, xlm] });
        const balances = new Map<string, bigint>([[usdc.token, 480n], [xlm.token, 70n]]);
        const sent: [string, bigint][] = [];
        let failXlm = true;
        const io = {
            balanceOf: async (token: string) => balances.get(token)!,
            transfer: async (step: { token: string; code: string; amount: bigint }) => {
                if (step.code === 'XLM' && failXlm) throw new Error('network down');
                sent.push([step.code, step.amount]);
                balances.set(step.token, 0n);
            },
        };

        const first = await runMigration(plan, io);
        expect(sent).toEqual([['USDC', 480n]]); // the live amount, not the planned 500
        expect(first.failed?.error).toBe('network down');
        expect(first.remaining.map((s) => s.code)).toEqual(['XLM']);

        failXlm = false;
        const second = await runMigration(plan, io);
        expect(sent).toEqual([['USDC', 480n], ['XLM', 70n]]); // USDC is not sent again
        expect(second.failed).toBeUndefined();
        expect(second.remaining).toEqual([]);
    });
});
