// Copied from frontend/wallet/lib/linkCode.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The code in a money link, for the website and the app alike. The app copies this
 * file and its test, so it imports nothing: SHA-256 is handed to it.
 *
 *   https://app.useveilapp.xyz/m#<code>        real money
 *   https://app.useveilapp.xyz/mt#<code>       test money
 *   https://app.useveilapp.xyz/m#<code>.<note>
 *
 * The code is 18 bytes in base58, always 25 letters and digits, so that a double
 * tap takes all of it and no chat ends the link inside it:
 *
 *   secret  16 bytes. Whoever has them has the money.
 *   check   the first 2 bytes of SHA-256("veil:link:check:v1:" + passphrase + secret).
 *
 * The secret key (seed) of the link's account on Stellar is
 *
 *   SHA-256("veil:link:key:v1:" + passphrase + secret)
 *
 * where the passphrase is the network's own. So a code belongs to one network, and
 * opens nothing on the other. Everything stands after the `#`, which a browser gives
 * to no server.
 */

export type LinkNetwork = 'mainnet' | 'testnet'
export type Sha256 = (bytes: Uint8Array) => Uint8Array

/** The names that Stellar's networks sign with. */
export const PASSPHRASE: Record<LinkNetwork, string> = {
  mainnet: 'Public Global Stellar Network ; September 2015',
  testnet: 'Test SDF Network ; September 2015',
}

const SECRET = 16
const CHECK = 2
const LETTERS = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
/** As many letters as 18 bytes can need. A shorter number has 1 in front, so a code that was cut is known by its length. */
const LENGTH = 25

/** SHA-256 over a label, the network's passphrase and the secret. The label and the passphrase are plain ASCII. */
function digest(label: string, secret: Uint8Array, network: LinkNetwork, sha256: Sha256): Uint8Array {
  const front = Array.from(label + PASSPHRASE[network], (letter) => letter.charCodeAt(0))
  return sha256(Uint8Array.from([...front, ...secret]))
}
const checkOf = (secret: Uint8Array, network: LinkNetwork, sha256: Sha256) => digest('veil:link:check:v1:', secret, network, sha256).slice(0, CHECK)

/** The seed of the link's account, 32 bytes. */
export const seedOf = (secret: Uint8Array, network: LinkNetwork, sha256: Sha256): Uint8Array => digest('veil:link:key:v1:', secret, network, sha256)

// ── The code ───────────────────────────────────────────────────────────────

/** The code of 16 secret bytes on a network. */
export function makeCode(secret: Uint8Array, network: LinkNetwork, sha256: Sha256): string {
  if (secret.length !== SECRET) throw new Error('The secret of a link is 16 bytes.')
  let number = [...secret, ...checkOf(secret, network, sha256)].reduce((sum, byte) => sum * 256n + BigInt(byte), 0n)
  let code = ''
  for (let i = 0; i < LENGTH; i++) {
    code = LETTERS[Number(number % 58n)] + code
    number /= 58n
  }
  return code
}

/**
 * Why a code is refused. `missing`: there is none. `cut`: its end is missing.
 * `changed`: it is not one that was ever made. `other-network`: it is a good one,
 * for the other network than the address says.
 */
export type WrongCode = 'missing' | 'cut' | 'changed' | 'other-network'

/** The 16 secret bytes in a code, or why there are none. Nothing is guessed. */
export function readCode(code: string, network: LinkNetwork, sha256: Sha256): { ok: true; secret: Uint8Array } | { ok: false; why: WrongCode } {
  if (code === '') return { ok: false, why: 'missing' }
  const digits = Array.from(code, (letter) => LETTERS.indexOf(letter))
  if (digits.includes(-1)) return { ok: false, why: 'changed' }
  if (code.length < LENGTH) return { ok: false, why: 'cut' }
  let number = digits.reduce((sum, digit) => sum * 58n + BigInt(digit), 0n)
  if (code.length > LENGTH || number >= 256n ** BigInt(SECRET + CHECK)) return { ok: false, why: 'changed' }
  const bytes = new Uint8Array(SECRET + CHECK)
  for (let i = bytes.length - 1; i >= 0; i--) {
    bytes[i] = Number(number % 256n)
    number /= 256n
  }
  const secret = bytes.slice(0, SECRET)
  const isOf = (which: LinkNetwork) => checkOf(secret, which, sha256).every((byte, i) => byte === bytes[SECRET + i])
  if (isOf(network)) return { ok: true, secret }
  return { ok: false, why: isOf(network === 'mainnet' ? 'testnet' : 'mainnet') ? 'other-network' : 'changed' }
}

// ── The note ───────────────────────────────────────────────────────────────

/** A letter as it stands in a link. All but plain letters, digits and - is in percent signs: a chat may end a link there. */
function letterInLink(letter: string): string {
  if (letter === ' ') return '_'
  if (/[A-Za-z0-9-]/.test(letter)) return letter
  const written = encodeURIComponent(letter)
  return written === letter ? `%${letter.charCodeAt(0).toString(16).toUpperCase()}` : written
}
/** One line, without halves of a letter, which cannot be written at all. */
const oneLine = (note: string) => note.replace(/[\uD800-\uDFFF]/gu, '').replace(/\s+/gu, ' ').trim()

/** The note as it was written. Of one that was cut, what is left: the money never depends on it. */
function noteFrom(text: string): string {
  // Such a mark stands in a note in percent signs. So this is what somebody typed behind the link.
  const written = text.replace(/[!-,./:-@[-^`{-~]+$/, '').replace(/_/g, ' ')
  // A letter of four bytes that was cut leaves 11 characters at most.
  for (let lost = 0; lost < 12; lost++) {
    try {
      return oneLine(decodeURIComponent(written.slice(0, Math.max(0, written.length - lost))))
    } catch {
      // Cut in the middle of a letter: without it, then.
    }
  }
  return ''
}

// ── The link ───────────────────────────────────────────────────────────────

/** The link as it is sent. */
export function linkText(code: string, network: LinkNetwork, note = ''): string {
  const words = Array.from(oneLine(note), letterInLink).join('')
  return `https://app.useveilapp.xyz/${network === 'mainnet' ? 'm' : 'mt'}#${code}${words && `.${words}`}`
}

/**
 * What a link says, from its whole address or from the path on. Null when it is not
 * the address of a money link. The site is not looked at.
 */
export function readLink(address: string, sha256: Sha256): { ok: true; network: LinkNetwork; secret: Uint8Array; note: string } | { ok: false; network: LinkNetwork; why: WrongCode } | null {
  const parts = /^(?:https?:\/\/[^/?#]*)?\/(mt?)\/?(?:\?[^#]*)?(?:#([\s\S]*))?$/.exec(address)
  if (!parts) return null
  const network = parts[1] === 'm' ? 'mainnet' : 'testnet'
  const after = parts[2] ?? ''
  const code = /^[A-Za-z0-9]*/.exec(after)![0]
  const read = readCode(code, network, sha256)
  if (!read.ok) return { ok: false, network, why: read.why }
  return { ok: true, network, secret: read.secret, note: after[code.length] === '.' ? noteFrom(after.slice(code.length + 1)) : '' }
}
