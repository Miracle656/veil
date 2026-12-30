/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Account, Address, Keypair, MuxedAccount, StrKey, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';

import {
    LEDGERS_PER_DAY,
    MAX_ALLOWANCE_RECIPIENTS,
    allowanceGrantArgs,
    allowanceRecipientArgs,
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

describe('v2 allowances with a recipient list', () => {
    const recipients = fixture.allowlist.recipients as string[];
    const withList = (policy: string, addresses: string[] = recipients) => grant({ recipients: { policy, addresses } });
    const policyKeys = (args: xdr.ScVal[]) => args[4].map()!.map((e) => scValToNative(e.key()) as string);

    it('encodes the grant exactly as the contracts were tested against', () => {
        expect(withList(fixture.allowlist.listPolicy).map((v) => v.toXDR('base64'))).toEqual(fixture.allowlist.grantArgsXdr);
    });

    it('puts the two policies in the order the network requires', () => {
        // 04 01 01... sorts before the spending limit's 04 04 04...; 0b 0b... after it.
        expect(policyKeys(withList(fixture.allowlist.listPolicy))).toEqual([fixture.allowlist.listPolicy, fixture.allowance.policy]);
        expect(policyKeys(withList(contract(0x0b)))).toEqual([fixture.allowance.policy, contract(0x0b)]);
    });

    it('keeps the spending limit and lists the recipients in the order given', () => {
        const entries = withList(contract(0x0b))[4].map()!;
        expect(scValToNative(entries[0].val())).toEqual({ period_ledgers: 1000, spending_limit: 100n });
        expect(scValToNative(entries[1].val())).toEqual({ recipients });
    });

    it('refuses a list the policy would reject', () => {
        const many = Array.from({ length: MAX_ALLOWANCE_RECIPIENTS + 1 }, (_, i) => contract(0x40 + i));
        expect(() => withList(contract(0x0b), [])).toThrow(/1 to 20/);
        expect(() => withList(contract(0x0b), many)).toThrow(/1 to 20/);
        expect(() => withList(contract(0x0b), many.slice(0, MAX_ALLOWANCE_RECIPIENTS))).not.toThrow();
        expect(() => withList(contract(0x0b), [recipients[0], recipients[0]])).toThrow(/twice/);
        expect(() => withList(fixture.allowance.policy)).toThrow(/two different policy contracts/);
    });

    it('asks for base addresses, since a muxed recipient counts as its base', () => {
        const muxed = new MuxedAccount(new Account(recipients[1], '0'), '7').accountId();
        expect(muxed.startsWith('M')).toBe(true);
        expect(() => withList(contract(0x0b), [muxed])).toThrow(/base address/);
        expect(() => allowanceRecipientArgs({ recipient: muxed, ruleId: 1, account: fixture.account })).toThrow(/base address/);
    });

    it('builds the arguments to add or remove one recipient', () => {
        const args = allowanceRecipientArgs({ recipient: recipients[1], ruleId: 3, account: fixture.account });
        expect(args.map((v) => scValToNative(v))).toEqual([recipients[1], 3, fixture.account]);
        expect(args[1].switch().name).toBe('scvU32');
        expect(() => allowanceRecipientArgs({ recipient: recipients[1], ruleId: 0, account: fixture.account })).toThrow(/positive/);
    });
});
