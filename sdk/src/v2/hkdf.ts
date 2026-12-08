import { hash } from '@stellar/stellar-sdk';

/**
 * HKDF-SHA256 (RFC 5869) without WebCrypto. React Native has no
 * `crypto.subtle`, and the keys derived here decide wallet addresses, so the
 * same code must run on web, Android and iPhone. Built on the SHA-256 the
 * Stellar SDK already ships. Checked against Node's `hkdfSync` in the tests.
 */
const BLOCK = 64;

function sha256(data: Uint8Array): Uint8Array {
    return new Uint8Array(hash(Buffer.from(data)));
}

function concat(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
    const k = new Uint8Array(BLOCK);
    k.set(key.length > BLOCK ? sha256(key) : key);
    const inner = k.map((b) => b ^ 0x36);
    const outer = k.map((b) => b ^ 0x5c);
    const out = sha256(concat(outer, sha256(concat(inner, message))));
    k.fill(0);
    inner.fill(0);
    outer.fill(0);
    return out;
}

/** HKDF-SHA256 with an empty salt, as every Veil derivation uses it. */
export function hkdfSha256(ikm: Uint8Array, info: Uint8Array, length = 32): Uint8Array {
    if (length <= 0 || length > 255 * 32) throw new Error('Bad HKDF output length.');
    const prk = hmacSha256(new Uint8Array(32), ikm);
    const out = new Uint8Array(length);
    let previous: Uint8Array = new Uint8Array(0);
    for (let i = 1, at = 0; at < length; i++) {
        previous = hmacSha256(prk, concat(previous, info, new Uint8Array([i])));
        out.set(previous.subarray(0, Math.min(32, length - at)), at);
        at += 32;
    }
    prk.fill(0);
    return out;
}
