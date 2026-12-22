/**
 * Just enough of Stellar's address format to tell a real address from a typo,
 * with no dependency: the marketing site does not ship the Stellar SDK and a
 * year-in-review page is not a reason to add 300 KB of it.
 *
 * An address is base32 of: one version byte, a 32-byte payload, and a CRC16
 * (XModem) of the two, low byte first.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

const VERSION = { account: 6 << 3, contract: 2 << 3, muxed: 12 << 3 } as const

function crc16(bytes: Uint8Array): number {
  let crc = 0
  for (const b of bytes) {
    crc ^= b << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}

function base32Decode(text: string): Uint8Array | null {
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const ch of text) {
    const n = ALPHABET.indexOf(ch)
    if (n < 0) return null
    value = (value << 5) | n
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((value >>> bits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

function base32Encode(bytes: Uint8Array): string {
  let out = ''
  let bits = 0
  let value = 0
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += ALPHABET[(value >>> bits) & 31]
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out
}

function checksumOk(raw: Uint8Array): boolean {
  const body = raw.subarray(0, raw.length - 2)
  const want = raw[raw.length - 2] | (raw[raw.length - 1] << 8)
  return crc16(body) === want
}

export type AddressKind = 'account' | 'contract' | 'muxed' | 'invalid'

/** What kind of address this is, checksum included. */
export function addressKind(input: string): AddressKind {
  const text = input.trim()
  if (!/^[A-Z2-7]+$/.test(text)) return 'invalid'
  const raw = base32Decode(text)
  if (!raw || raw.length < 35 || !checksumOk(raw)) return 'invalid'
  if (text.length === 56 && raw[0] === VERSION.account) return 'account'
  if (text.length === 56 && raw[0] === VERSION.contract) return 'contract'
  if (text.length === 69 && raw[0] === VERSION.muxed) return 'muxed'
  return 'invalid'
}

/** The C… address for a 32-byte contract id. */
export function contractAddress(id: Uint8Array): string {
  const body = new Uint8Array(33)
  body[0] = VERSION.contract
  body.set(id, 1)
  const crc = crc16(body)
  const full = new Uint8Array(35)
  full.set(body)
  full[33] = crc & 0xff
  full[34] = crc >>> 8
  return base32Encode(full)
}

/**
 * The contract a Soroban call was made to, read from the first argument the
 * history service reports for it (a base64 address value: type 18, then
 * address type 1 for a contract, then the 32-byte id). Null for anything else.
 */
export function contractFromParameter(base64: string): string | null {
  try {
    const bin = atob(base64)
    if (bin.length !== 40) return null
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    const word = (at: number) => (bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]
    if (word(0) !== 18 || word(4) !== 1) return null
    return contractAddress(bytes.subarray(8))
  } catch {
    return null
  }
}

/** GABC…WXYZ */
export function shortAddress(address: string, lead = 4, tail = 4): string {
  // Only a real address is long enough to need shortening; a label is shown whole.
  return address.length < 40 ? address : `${address.slice(0, lead)}…${address.slice(-tail)}`
}
