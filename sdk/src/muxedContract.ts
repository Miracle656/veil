/**
 * Muxed contract addresses: a contract's address (C…) and a number in one
 * string that starts with W (CAP-84, Protocol 30; SEP-23 v1.4.0). Stellar's own
 * tokens pay one as they pay the contract, and write the number down in the
 * payment's event, so one contract can give everybody an address of their own.
 *
 * The Stellar SDK that Veil uses (14.x) does not know this kind of address, so
 * it is written out here, with no imports. Not exported from the package's
 * index, which has a size budget: the web wallet reaches it as
 * `@veil/muxed-contract`.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** SEP-23's version bytes: the kind of address in the top five bits, SHA-256 (0) in the rest. */
const CONTRACT = 2 << 3;
const MUXED_CONTRACT = 22 << 3;

const CONTRACT_ID_BYTES = 32;
const ID_BYTES = 8;

/** The largest number an address can carry: it has 64 bits. */
export const MAX_MUXED_ID = 18_446_744_073_709_551_615n;

export interface MuxedContract {
    /** The contract the money goes to, C…. */
    contract: string;
    /** The number that says which of its addresses was paid. */
    id: bigint;
}

function crc16xmodem(bytes: Uint8Array): number {
    let crc = 0;
    for (const byte of bytes) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
    }
    return crc;
}

function toBase32(bytes: Uint8Array): string {
    let text = '';
    let held = 0;
    let bits = 0;
    for (const byte of bytes) {
        held = (held << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            text += ALPHABET[(held >> bits) & 31];
        }
        held &= (1 << bits) - 1;
    }
    return bits > 0 ? text + ALPHABET[(held << (5 - bits)) & 31] : text;
}

/** The whole bytes in `text`, or null at a character that is not base32. */
function fromBase32(text: string): Uint8Array | null {
    const bytes: number[] = [];
    let held = 0;
    let bits = 0;
    for (const char of text) {
        const value = ALPHABET.indexOf(char);
        if (value < 0) return null;
        held = (held << 5) | value;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((held >> bits) & 255);
        }
        held &= (1 << bits) - 1;
    }
    return Uint8Array.from(bytes);
}

function encode(version: number, payload: Uint8Array): string {
    const bytes = new Uint8Array(payload.length + 3);
    bytes[0] = version;
    bytes.set(payload, 1);
    const crc = crc16xmodem(bytes.subarray(0, payload.length + 1));
    bytes[payload.length + 1] = crc & 255;
    bytes[payload.length + 2] = crc >> 8;
    return toBase32(bytes);
}

/** What an address of one kind and length holds, or null when `text` is not one. */
function decode(text: unknown, version: number, length: number): Uint8Array | null {
    if (typeof text !== 'string' || text.length !== Math.ceil(((length + 3) * 8) / 5)) return null;
    const bytes = fromBase32(text);
    if (bytes === null || bytes[0] !== version) return null;
    const payload = bytes.slice(1, length + 1);
    // SEP-23: an address is valid only when what it holds makes the same string
    // again. That covers the checksum, and the bits that are left over at the end.
    return encode(version, payload) === text ? payload : null;
}

/** The address of `contract` that carries `id`. Throws when either cannot be in one. */
export function encodeMuxedContract(contract: string, id: bigint): string {
    const contractId = decode(contract, CONTRACT, CONTRACT_ID_BYTES);
    if (contractId === null) throw new TypeError('Not a contract address (C…).');
    if (typeof id !== 'bigint' || id < 0n || id > MAX_MUXED_ID) {
        throw new RangeError('The number in a muxed address is a whole one from 0 to 2^64 - 1.');
    }
    const payload = new Uint8Array(CONTRACT_ID_BYTES + ID_BYTES);
    payload.set(contractId);
    new DataView(payload.buffer).setBigUint64(CONTRACT_ID_BYTES, id);
    return encode(MUXED_CONTRACT, payload);
}

/** The contract and the number in a W… address, or null for anything that is not exactly one. */
export function decodeMuxedContract(address: string): MuxedContract | null {
    const payload = decode(address, MUXED_CONTRACT, CONTRACT_ID_BYTES + ID_BYTES);
    if (payload === null) return null;
    return {
        contract: encode(CONTRACT, payload.slice(0, CONTRACT_ID_BYTES)),
        id: new DataView(payload.buffer).getBigUint64(CONTRACT_ID_BYTES),
    };
}

/** Whether `value` is a muxed contract address, W…. */
export function isMuxedContract(value: string): boolean {
    return decodeMuxedContract(value) !== null;
}
