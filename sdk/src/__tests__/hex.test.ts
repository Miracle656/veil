import { bufferToHex, hexToUint8Array } from '../utils';

describe('hexToUint8Array', () => {
    it('decodes lower-case hex', () => {
        expect(hexToUint8Array('04ff00')).toEqual(new Uint8Array([0x04, 0xff, 0x00]));
        expect(hexToUint8Array('0123456789abcdef')).toEqual(
            new Uint8Array([0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]),
        );
    });

    it('decodes upper-case and mixed-case hex', () => {
        expect(hexToUint8Array('04FF00')).toEqual(new Uint8Array([0x04, 0xff, 0x00]));
        expect(hexToUint8Array('ABCDEF')).toEqual(new Uint8Array([0xab, 0xcd, 0xef]));
        expect(hexToUint8Array('aBcDeF')).toEqual(new Uint8Array([0xab, 0xcd, 0xef]));
    });

    it('gives an empty array for the empty string', () => {
        expect(hexToUint8Array('')).toEqual(new Uint8Array());
    });

    it('round-trips with bufferToHex', () => {
        const bytes = new Uint8Array([0, 1, 127, 128, 255]);
        expect(hexToUint8Array(bufferToHex(bytes))).toEqual(bytes);
    });

    it('rejects an odd length', () => {
        expect(() => hexToUint8Array('abc')).toThrow('Invalid hex string');
        expect(() => hexToUint8Array('0')).toThrow('Invalid hex string');
    });

    it.each([
        ['zz', 'used to give [0]'],
        ['0x04ff', 'used to give [0, 4, 255]'],
        ['4g', 'used to give [4]'],
    ])('rejects %s (%s)', (input) => {
        expect(() => hexToUint8Array(input)).toThrow('Invalid hex string');
    });

    it.each(['g0', '0g', '  ', 'ab cd', 'ab\ncd', '-1', '+f', '1.', 'é0'])('rejects %j', (input) => {
        expect(() => hexToUint8Array(input)).toThrow('Invalid hex string');
    });

    it('does not put the input in the error message', () => {
        const secret = 'zzsecretvalue1234567890zz';
        let message = '';
        try {
            hexToUint8Array(secret);
        } catch (err) {
            message = (err as Error).message;
        }
        expect(message).toBe('Invalid hex string');
        expect(message).not.toContain(secret);
    });
});
