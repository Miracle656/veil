/** @jest-environment node */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Address, Keypair, StrKey, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';

import {
    LEDGERS_PER_DAY,
    allowanceGrantArgs,
    authDigest,
    ed25519Signer,
    signAllowanceAuthEntry,
    signaturePayload,
} from '../v2';

const fixture = JSON.parse(
    readFileSync(join(__dirname, '..', '..', '..', 'contracts-v2', 'tests', 'fixtures', 'interop.json'), 'utf8'),
);
const contract = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));
const networkPassphrase = 'Test SDF Network ; September 2015';
const key = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x21));
const signer = ed25519Signer(fixture.allowance.ed25519Verifier, new Uint8Array(key.rawPublicKey()));
const grant = (over: Partial<Parameters<typeof allowanceGrantArgs>[0]> = {}) =>
    allowanceGrantArgs({
        token: fixture.allowance.token,
        signer,
        policy: fixture.allowance.policy,
        limit: 100n,
        periodLedgers: 1000,
        ...over,
    });

function transferEntry(account: string, sub: xdr.SorobanAuthorizedInvocation[] = []): xdr.SorobanAuthorizationEntry {
    const invocation = new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
                contractAddress: Address.fromString(contract(9)).toScAddress(),
                functionName: 'transfer',
                args: [Address.fromString(account).toScVal(), Address.fromString(contract(5)).toScVal(), nativeToScVal(10n, { type: 'i128' })],
            }),
        ),
        subInvocations: sub,
    });
    return new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
            new xdr.SorobanAddressCredentials({
                address: Address.fromString(account).toScAddress(),
                nonce: new xdr.Int64(42),
                signatureExpirationLedger: 0,
                signature: xdr.ScVal.scvVoid(),
            }),
        ),
        rootInvocation: invocation,
    });
}

describe('v2 allowances', () => {
    it('encodes the grant exactly as the contracts were tested against', () => {
        expect(grant().map((v) => v.toXDR('base64'))).toEqual(fixture.allowance.grantArgsXdr);
    });

    it('scopes the rule to one token, one signer and one policy', () => {
        const [type, name, validUntil, signers, policies] = grant({ name: 'assistant', validUntilLedger: 777 });
        expect(scValToNative(type)).toEqual(['CallContract', fixture.allowance.token]);
        expect(scValToNative(name)).toBe('assistant');
        expect(scValToNative(validUntil)).toBe(777);
        expect(signers.vec()).toHaveLength(1);
        const entries = policies.map()!;
        expect(entries).toHaveLength(1);
        expect(scValToNative(entries[0].key())).toBe(fixture.allowance.policy);
        expect(scValToNative(entries[0].val())).toEqual({ period_ledgers: 1000, spending_limit: 100n });
    });

    it('refuses a limit, period or name the policy or account would reject', () => {
        expect(() => grant({ limit: 0n })).toThrow(/more than zero/);
        expect(() => grant({ limit: -1n })).toThrow(/more than zero/);
        expect(() => grant({ periodLedgers: 0 })).toThrow(/ledgers/);
        expect(() => grant({ periodLedgers: 1.5 })).toThrow(/ledgers/);
        expect(() => grant({ name: '' })).toThrow(/characters/);
        expect(() => grant({ name: 'x'.repeat(21) })).toThrow(/characters/);
        expect(LEDGERS_PER_DAY).toBe(17_280);
    });

    it('signs with the allowance key alone, under the allowance rule', async () => {
        const account = fixture.account as string;
        const signed = await signAllowanceAuthEntry(transferEntry(account), {
            networkPassphrase,
            account,
            signatureExpirationLedger: 1234,
            ruleId: 1,
            signer,
            sign: (digest) => new Uint8Array(key.sign(Buffer.from(digest))),
        });
        const credentials = signed.credentials().address();
        expect(credentials.signatureExpirationLedger()).toBe(1234);
        const payload = scValToNative(credentials.signature()) as {
            context_rule_ids: number[];
            signers: Map<unknown, Uint8Array> | Record<string, Uint8Array>;
        };
        expect(payload.context_rule_ids).toEqual([1]);
        const map = credentials.signature().map()!.find((e) => scValToNative(e.key()) === 'signers')!.val().map()!;
        expect(map).toHaveLength(1);
        const digest = authDigest(
            account,
            signaturePayload(networkPassphrase, credentials.nonce(), 1234, signed.rootInvocation()),
            [1],
        );
        expect(key.verify(Buffer.from(digest), Buffer.from(map[0].val().bytes()))).toBe(true);
    });

    it('will not sign under the wallet\'s own rule or for nested calls', async () => {
        const account = fixture.account as string;
        const base = {
            networkPassphrase,
            account,
            signatureExpirationLedger: 1,
            signer,
            sign: (digest: Uint8Array) => new Uint8Array(key.sign(Buffer.from(digest))),
        };
        await expect(signAllowanceAuthEntry(transferEntry(account), { ...base, ruleId: 0 })).rejects.toThrow(/positive/);
        const nested = transferEntry(account, [transferEntry(account).rootInvocation()]);
        await expect(signAllowanceAuthEntry(nested, { ...base, ruleId: 1 })).rejects.toThrow(/nested/);
    });
});
