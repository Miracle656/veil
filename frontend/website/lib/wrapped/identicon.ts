/**
 * The pixel picture Lobstr, StellarTerm and StellarExpert show beside a Stellar
 * address. It is drawn from the address itself, so the same account gets the
 * same picture in every wallet that follows the scheme, and people recognise
 * their own.
 *
 * This follows Lobstr's published algorithm exactly (Lobstrco/stellar-identicon-js),
 * the same one the Veil mobile app uses (`frontend/mobile/components/StellarIdenticon.tsx`):
 * base32-decode the address, take bytes 2..16 of the raw key, colour from the
 * first of those at HSV(byte/255, 0.7, 0.8), and fill a 7 x 7 grid mirrored
 * down the middle, one bit per cell, from the rest.
 *
 * It is worked out in the browser. Fetching it from Lobstr's image service
 * would send them every address someone looks up here.
 */

export const IDENTICON_GRID = 7
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function decodeBase32(input: string): number[] {
  const buf: number[] = []
  let shift = 8
  let carry = 0
  for (const char of input.toUpperCase()) {
    const symbol = B32.indexOf(char) & 0xff
    shift -= 5
    if (shift > 0) {
      carry |= symbol << shift
    } else if (shift < 0) {
      buf.push(carry | (symbol >> -shift))
      shift += 8
      carry = (symbol << shift) & 0xff
    } else {
      buf.push(carry | symbol)
      shift = 8
      carry = 0
    }
  }
  if (shift !== 8 && carry !== 0) buf.push(carry)
  return buf
}

function hsvToRgb(h: number, s: number, v: number): string {
  const i = Math.floor(h * 6)
  const f = h * 6 - i
  const p = v * (1 - s)
  const q = v * (1 - f * s)
  const t = v * (1 - (1 - f) * s)
  const [r, g, b] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6]
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`
}

function bitAt(position: number, bytes: number[]): boolean {
  const byte = bytes[Math.floor(position / 8)]
  if (byte === undefined) return false
  return (byte & (1 << (7 - (position % 8)))) !== 0
}

/** The colour and the filled cells of an address's picture. */
export function identicon(address: string): { color: string; cells: { x: number; y: number }[] } {
  const bytes = decodeBase32(address).slice(2, 16)
  const color = hsvToRgb((bytes[0] ?? 0) / 255, 0.7, 0.8)
  const bits = bytes.slice(1)
  const half = Math.ceil(IDENTICON_GRID / 2)
  const cells: { x: number; y: number }[] = []
  for (let column = 0; column < half; column++) {
    for (let row = 0; row < IDENTICON_GRID; row++) {
      if (!bitAt(column + row * half, bits)) continue
      cells.push({ x: column, y: row })
      const mirror = IDENTICON_GRID - column - 1
      if (mirror !== column) cells.push({ x: mirror, y: row })
    }
  }
  return { color, cells }
}
