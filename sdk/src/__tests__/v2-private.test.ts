/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Address, Keypair, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';

import {
    DIRECTORY_PRF_SALT,
    QUANTUM_PRF_SALT,
    authDigest,
    deriveDirectoryKey,
    derivePrivateAccountSeeds,
    discoverPrivateAccounts,
    hkdfSha256,
    hmacSha256,
    nextPrivateAccountIndex,
    openDirectory,
    predictAccountAddress,
    privateAccountKeys,
    privateAccountPrfSalt,
    privateAccountSigners,
    sealDirectory,
    signPrivateAuthEntry,
    signaturePayload,
    type AccountDirectory,
    type MlDsa65,
} from '../v2';
import { FEE_PAYER_PRF_SALT } from '../crypto/prf';

const fixture = JSON.parse(
    readFileSync(join(__dirname, '..', '..', '..', 'contracts-v2', 'tests', 'fixtures', 'interop.json'), 'utf8'),
);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const sha256 = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
const contract = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));
const unhex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));
/**
 * Stands in for ML-DSA-65 (the real library is ESM-only and jest here is not):
 * right sizes, keys that depend on the whole seed. The real algorithm is
 * exercised by the interop fixture, which the contract tests verify.
 */
const mlDsa: MlDsa65 = {
    keygen: (seed) => {
        const publicKey = new Uint8Array(1952);
        for (let i = 0; i < publicKey.length; i += 32) publicKey.set(sha256(new Uint8Array([...seed, i & 0xff, i >> 8])), i);
        return { publicKey, secretKey: new Uint8Array(4032).fill(seed[0]!) };
    },
    sign: () => new Uint8Array(3309).fill(7),
};
const prf = (byte: number) => new Uint8Array(32).fill(byte);
const verifiers = { ed25519Verifier: contract(3), mldsaVerifier: contract(2) };
const networkPassphrase = 'Veil v2 interop fixture';

describe('private account key derivation (frozen: these values decide addresses)', () => {
    it('uses one PRF salt per account, apart from every other Veil salt', () => {
        expect(text(privateAccountPrfSalt(0))).toBe('veil/prf/private-account/v1/0');
        expect(text(privateAccountPrfSalt(17))).toBe('veil/prf/private-account/v1/17');
        expect(text(DIRECTORY_PRF_SALT)).toBe('veil/prf/account-directory/v1');
        const all = [privateAccountPrfSalt(0), privateAccountPrfSalt(1), DIRECTORY_PRF_SALT, QUANTUM_PRF_SALT, FEE_PAYER_PRF_SALT].map(text);
        expect(new Set(all).size).toBe(all.length);
    });

    it('refuses an index that is not a small non-negative integer', () => {
        for (const bad of [-1, 1.5, Number.NaN, 2 ** 31]) {
            expect(() => privateAccountPrfSalt(bad)).toThrow('index');
        }
    });

    it('matches the test vector', async () => {
        const seeds = await derivePrivateAccountSeeds(prf(0x2a));
        expect(hex(seeds.ed25519Seed)).not.toBe(hex(seeds.mlDsaSeed));
        expect(hex(seeds.mlDsaSeed)).toBe('7af9725216c1aed17f1b4d83c23957803b417c04f1343583c5be73b8fb9438c8');
        const keys = await privateAccountKeys(mlDsa, prf(0x2a));
        expect(hex(keys.ed25519PublicKey)).toBe('7a81619692ff81bfee56049e62b31f63d52332c0ef4bf28d700174d6f4a5d763');
        expect(hex(keys.ed25519PublicKey)).toBe(fixture.private.ed25519PublicKey);
        // With the real ML-DSA-65 key for that seed (from the fixture), the address is:
        const quantumPublicKey = unhex(fixture.private.quantumPublicKey);
        expect(hex(sha256(quantumPublicKey))).toBe('c73563c6a6dc0d3b512390efeb033f7ec5e525794807f110c3f6b27144d1abdb');
        const account = predictAccountAddress({
            networkPassphrase,
            factory: fixture.factory,
            signers: privateAccountSigners(verifiers, { ed25519PublicKey: keys.ed25519PublicKey, quantumPublicKey }),
        });
        expect(account).toBe('CBMQSV3B7NBXQKBCYPAEYQJV7LAVSYWBIMAKQJM47YN665E6QF3CKXQP');
        expect(account).toBe(fixture.private.account);
    });

    it('gives two accounts nothing in common', async () => {
        const a = await privateAccountKeys(mlDsa, prf(1));
        const b = await privateAccountKeys(mlDsa, prf(2));
        expect(hex(a.ed25519PublicKey)).not.toBe(hex(b.ed25519PublicKey));
        expect(hex(a.quantumPublicKey)).not.toBe(hex(b.quantumPublicKey));
        const [sa, sb] = [privateAccountSigners(verifiers, a), privateAccountSigners(verifiers, b)];
        for (const x of sa) for (const y of sb) expect(hex(x.keyData)).not.toBe(hex(y.keyData));
    });

    it('rejects a short PRF output', async () => {
        await expect(privateAccountKeys(mlDsa, new Uint8Array(16))).rejects.toThrow('32 bytes');
    });
});

describe('HKDF without WebCrypto', () => {
    it('agrees with Node for many inputs and lengths', () => {
        for (let i = 0; i < 40; i++) {
            const ikm = new Uint8Array(randomBytes(32 + (i % 5) * 20));
            const info = new Uint8Array(randomBytes(i * 3));
            const length = [16, 32, 33, 64, 100][i % 5]!;
            const want = new Uint8Array(hkdfSync('sha256', ikm, new Uint8Array(0), info, length));
            expect(hex(hkdfSha256(ikm, info, length))).toBe(hex(want));
        }
    });

    it('matches the RFC 4231 HMAC test case 2', () => {
        const mac = hmacSha256(new TextEncoder().encode('Jefe'), new TextEncoder().encode('what do ya want for nothing?'));
        expect(hex(mac)).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
    });
});

describe('signPrivateAuthEntry', () => {
    const token = contract(9);

    function entry(account: string): xdr.SorobanAuthorizationEntry {
        return new xdr.SorobanAuthorizationEntry({
            credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
                new xdr.SorobanAddressCredentials({
                    address: Address.fromString(account).toScAddress(),
                    nonce: xdr.Int64.fromString('77'),
                    signatureExpirationLedger: 0,
                    signature: xdr.ScVal.scvVoid(),
                }),
            ),
            rootInvocation: new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                    new xdr.InvokeContractArgs({
                        contractAddress: Address.fromString(token).toScAddress(),
                        functionName: 'transfer',
                        args: [Address.fromString(account).toScVal(), Address.fromString(token).toScVal(), nativeToScVal(10n, { type: 'i128' })],
                    }),
                ),
                subInvocations: [],
            }),
        });
    }

    it('signs the account digest with both keys and leaves the input alone', async () => {
        const keys = await privateAccountKeys(mlDsa, prf(0x2a));
        const account = fixture.private.account as string;
        const unsigned = entry(account);
        const before = unsigned.toXDR('base64');
        const signed = signPrivateAuthEntry(unsigned, {
            networkPassphrase, account, signatureExpirationLedger: 1234, verifiers, keys,
        });
        expect(unsigned.toXDR('base64')).toBe(before);

        const creds = signed.credentials().address();
        expect(creds.signatureExpirationLedger()).toBe(1234);
        const digest = authDigest(
            account,
            signaturePayload(networkPassphrase, creds.nonce(), 1234, signed.rootInvocation()),
            [0],
        );
        const sigs = creds.signature().map()!.find((e) => e.key().sym().toString() === 'signers')!.val().map()!;
        expect(sigs).toHaveLength(2);
        const raw = sigs.map((e) => new Uint8Array(e.val().bytes()));
        const ed = raw.find((s) => s.length === 64)!;
        expect(Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(Buffer.from(keys.ed25519PublicKey))).verify(Buffer.from(digest), Buffer.from(ed))).toBe(true);
        expect(raw.some((s) => s.length > 5000)).toBe(true); // the ML-DSA key and signature
    });

    it('cannot sign after destroy()', async () => {
        const keys = await privateAccountKeys(mlDsa, prf(3));
        keys.destroy();
        expect(() => keys.sign(new Uint8Array(32))).toThrow('destroyed');
    });
});

describe('account directory', () => {
    const directory: AccountDirectory = {
        version: 1,
        accounts: [
            { index: 0, address: contract(0x10), kind: 'derived', label: 'Savings' },
            { index: 1, address: contract(0x11), kind: 'derived' },
            { index: 0, address: contract(0x12), kind: 'passkey' },
        ],
    };

    it('round-trips, and only with the right key', async () => {
        const key = deriveDirectoryKey(prf(5));
        const blob = await sealDirectory(key, directory);
        expect(await openDirectory(key, blob)).toEqual(directory);
        await expect(openDirectory(deriveDirectoryKey(prf(6)), blob)).rejects.toThrow();
        const tampered = new Uint8Array(blob);
        tampered[40]! ^= 1;
        await expect(openDirectory(key, tampered)).rejects.toThrow();
    });

    it('does not show how many accounts there are, or repeat itself', async () => {
        const key = deriveDirectoryKey(prf(5));
        const one = await sealDirectory(key, { version: 1, accounts: directory.accounts.slice(0, 1) });
        const three = await sealDirectory(key, directory);
        expect(one.length).toBe(three.length);
        expect(hex(await sealDirectory(key, directory))).not.toBe(hex(three));
        expect(Buffer.from(three).includes(Buffer.from(contract(0x10)))).toBe(false);
    });

    it('numbers the next derived account', () => {
        expect(nextPrivateAccountIndex({ version: 1, accounts: [] })).toBe(0);
        expect(nextPrivateAccountIndex(directory)).toBe(2);
    });

    it('rebuilds the list by scanning until an unused index', async () => {
        const deployed = new Set(['a0', 'a1', 'a2']);
        const asked: number[] = [];
        const found = await discoverPrivateAccounts({
            addressAt: async (i) => { asked.push(i); return `a${i}`; },
            isDeployed: async (a) => deployed.has(a),
        });
        expect(found.map((f) => f.index)).toEqual([0, 1, 2]);
        expect(asked).toEqual([0, 1, 2, 3]);
    });
});
