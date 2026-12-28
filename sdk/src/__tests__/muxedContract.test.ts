import { StrKey } from '@stellar/stellar-sdk';
import { MAX_MUXED_ID, decodeMuxedContract, encodeMuxedContract, isMuxedContract } from '../muxedContract';

// SEP-23 v1.4.0's own vectors.
const CONTRACT = 'CA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUWDA';
const AT_0 = 'WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAWWC';
const AT_2_63 = 'WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAACWJY';

describe('muxed contract addresses', () => {
    it.each([
        [AT_0, 0n],
        [AT_2_63, 9223372036854775808n],
    ])('makes and reads SEP-23’s vector %s', (address, id) => {
        expect(encodeMuxedContract(CONTRACT, id)).toBe(address);
        expect(decodeMuxedContract(address)).toEqual({ contract: CONTRACT, id });
        expect(isMuxedContract(address)).toBe(true);
    });

    it('carries every id from 0 to 2^64 - 1 back unchanged', () => {
        expect(MAX_MUXED_ID).toBe(2n ** 64n - 1n);
        const contracts = [1, 77, 254].map((fill) => StrKey.encodeContract(Buffer.alloc(32, fill)));
        for (const contract of contracts) {
            for (const id of [0n, 1n, 255n, 2n ** 32n, 2n ** 53n + 1n, 2n ** 63n - 1n, MAX_MUXED_ID]) {
                const address = encodeMuxedContract(contract, id);
                expect(address).toMatch(/^W[A-Z2-7]{68}$/);
                expect(decodeMuxedContract(address)).toEqual({ contract, id });
            }
        }
    });

    it.each([-1n, MAX_MUXED_ID + 1n, 5 as unknown as bigint, '5' as unknown as bigint])('refuses %p as an id', (id) => {
        expect(() => encodeMuxedContract(CONTRACT, id)).toThrow(RangeError);
    });

    it('is made from a contract’s address alone', () => {
        const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));
        const wrongChecksum = `${CONTRACT.slice(0, -1)}B`;
        for (const other of [account, AT_0, wrongChecksum, CONTRACT.toLowerCase(), CONTRACT.slice(0, -1), ` ${CONTRACT}`, '']) {
            expect(() => encodeMuxedContract(other, 1n)).toThrow(TypeError);
        }
    });

    // SEP-23's invalid cases for this kind of address.
    it.each([
        ['left-over bits that are not zero', 'WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAWWD'],
        ['one character too many', 'WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAWWCA'],
        ['one byte too many', 'WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAAIOUI'],
        ['an algorithm that does not exist', 'W47QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAADXHW'],
        ['a wrong checksum', 'WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAAWWA'],
    ])('refuses %s', (_, address) => {
        expect(decodeMuxedContract(address)).toBeNull();
        expect(isMuxedContract(address)).toBe(false);
    });

    it('refuses an address with any one character changed', () => {
        for (let i = 0; i < AT_2_63.length; i++) {
            const other = AT_2_63[i] === 'Q' ? 'R' : 'Q';
            expect(decodeMuxedContract(AT_2_63.slice(0, i) + other + AT_2_63.slice(i + 1))).toBeNull();
        }
    });

    it('refuses other kinds of address, other lengths and other writing', () => {
        const muxedAccount = StrKey.encodeMed25519PublicKey(Buffer.alloc(40, 9));
        expect(muxedAccount).toHaveLength(69);
        const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));
        const others = [
            CONTRACT, account, muxedAccount, AT_0.toLowerCase(), AT_0.slice(0, -1), AT_0.slice(1), `${AT_0}===`,
            ` ${AT_0}`, `${AT_0}\n`, AT_0.replace('7', '1'), '', 'W', undefined as unknown as string, 7 as unknown as string,
        ];
        for (const other of others) expect(decodeMuxedContract(other)).toBeNull();
    });
});
