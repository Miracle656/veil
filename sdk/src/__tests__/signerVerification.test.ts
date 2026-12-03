import { matchWebAuthnSigner, recoverWalletByAddress, WalletContractNotFoundError } from '../recovery/signerVerification';
import { ADDRESS_RECOVERY_CASES } from '../../tests/fixtures/addressRecoveryCases';
import { base64UrlEncode } from '../utils';

const REGISTERED = '04' + '11'.repeat(64);
const UNREGISTERED = '04' + '22'.repeat(64);

describe('shared address recovery sequence', () => {
    it.each(ADDRESS_RECOVERY_CASES)('$name', async (testCase) => {
        const resolveSigners = jest.fn(async () => {
            if (testCase.resolution === 'not-found') {
                throw new WalletContractNotFoundError(testCase.address);
            }
            if (testCase.resolution === 'network-error') throw new Error('RPC unavailable');
            return testCase.resolution === 'empty' ? [] : [REGISTERED];
        });
        const authenticate = jest.fn(async () => testCase.authentication === 'registered' ? REGISTERED : UNREGISTERED);

        if (testCase.expected === 'accepted') {
            await expect(recoverWalletByAddress(testCase.address, { resolveSigners, authenticate })).resolves.toMatchObject({
                address: testCase.address,
                publicKey: REGISTERED,
            });
        } else {
            await expect(recoverWalletByAddress(testCase.address, { resolveSigners, authenticate }))
                .rejects.toMatchObject({ name: testCase.expected });
        }
        expect(resolveSigners).toHaveBeenCalledTimes(testCase.expected === 'InvalidWalletAddressError' ? 0 : 1);
    });
});

function rawToDer(raw: Uint8Array): Uint8Array {
    const r = raw.slice(0, 32);
    const s = raw.slice(32, 64);
    const encodeInt = (bytes: Uint8Array): number[] => {
        let i = 0;
        while (i < bytes.length - 1 && bytes[i] === 0) i++;
        const trimmed = bytes.slice(i);
        const needsPad = (trimmed[0] & 0x80) !== 0;
        return [0x02, trimmed.length + (needsPad ? 1 : 0), ...(needsPad ? [0x00] : []), ...trimmed];
    };
    const body = [...encodeInt(r), ...encodeInt(s)];
    return new Uint8Array([0x30, body.length, ...body]);
}

describe('matchWebAuthnSigner', () => {
    async function makeSignedAssertion(overrides?: { type?: string; challenge?: Uint8Array }) {
        const keyPair = await crypto.subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['sign', 'verify'],
        );
        const rawPublicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
        const challenge = new Uint8Array(32).fill(7);
        const clientData = JSON.stringify({
            type: overrides?.type ?? 'webauthn.get',
            challenge: base64UrlEncode(overrides?.challenge ?? challenge),
            origin: 'https://wallet.example',
        });
        const clientDataJSON = new TextEncoder().encode(clientData);
        const authenticatorData = new Uint8Array(37).fill(1);
        const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(clientDataJSON)));
        const message = new Uint8Array(authenticatorData.length + clientDataHash.length);
        message.set(authenticatorData);
        message.set(clientDataHash, authenticatorData.length);
        const rawSig = new Uint8Array(
            await crypto.subtle.sign({ name: 'ECDSA', hash: { name: 'SHA-256' } }, keyPair.privateKey, toArrayBuffer(message)),
        );
        return {
            challenge,
            rawPublicKey,
            assertion: {
                authenticatorData,
                clientDataJSON,
                signature: rawToDer(rawSig),
            },
        };
    }

    it('accepts a valid assertion matching a registered signer', async () => {
        const { challenge, rawPublicKey, assertion } = await makeSignedAssertion();
        const matched = await matchWebAuthnSigner([rawPublicKey], assertion, {
            challenge,
            expectedType: 'webauthn.get',
        });
        expect(matched).toBeTruthy();
    });

    it('rejects a wrong challenge', async () => {
        const { assertion, rawPublicKey } = await makeSignedAssertion({
            challenge: new Uint8Array(32).fill(9),
        });
        const matched = await matchWebAuthnSigner([rawPublicKey], assertion, {
            challenge: new Uint8Array(32).fill(7),
            expectedType: 'webauthn.get',
        });
        expect(matched).toBeNull();
    });

    it('rejects a wrong key', async () => {
        const { challenge, assertion } = await makeSignedAssertion();
        const otherKey = new Uint8Array(65);
        otherKey[0] = 0x04;
        otherKey.fill(0x33, 1);
        const matched = await matchWebAuthnSigner([otherKey], assertion, {
            challenge,
            expectedType: 'webauthn.get',
        });
        expect(matched).toBeNull();
    });

    it('rejects a wrong ceremony type', async () => {
        const { challenge, rawPublicKey, assertion } = await makeSignedAssertion({
            type: 'webauthn.create',
        });
        const matched = await matchWebAuthnSigner([rawPublicKey], assertion, {
            challenge,
            expectedType: 'webauthn.get',
        });
        expect(matched).toBeNull();
    });
});
