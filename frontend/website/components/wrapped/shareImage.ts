import type { Wrapped } from '@/lib/wrapped/types'
import { PERSONA, headlineStats } from '@/lib/wrapped/copy'
import { IDENTICON_GRID, identicon } from '@/lib/wrapped/identicon'

const W = 1080
const H = 1920
const GOLD = '#FDDA24'
const INK = '#0F0F0F'
const PAPER = '#FBF9F1'

/** The real family name behind one of the page's font variables (next/font hashes them). */
function family(variable: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(variable).trim()
  return value ? `${value}, ${fallback}` : fallback
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** Lines of text that fit a width, for the one sentence that can run long. */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const test = line ? `${line} ${word}` : word
    if (ctx.measureText(test).width > max && line) {
      lines.push(line)
      line = word
    } else line = test
  }
  if (line) lines.push(line)
  return lines
}

/** Shrink a font until the text fits on one line. */
function fit(ctx: CanvasRenderingContext2D, text: string, size: number, face: string, max: number): number {
  let s = size
  do ctx.font = `${s}px ${face}`
  while (ctx.measureText(text).width > max && (s -= 4) > 24)
  return s
}

/**
 * The picture people post: the summary pass, drawn at 1080 x 1920.
 *
 * The address is not written on it. It does carry the account's pixel picture,
 * the one Lobstr and StellarExpert draw for the same address, so the owner
 * recognises it as theirs. That picture is made from the start of the address,
 * so it is recognition, not a way to read the address back.
 */
export async function renderShareImage(w: Wrapped): Promise<Blob> {
  const anton = family('--font-anton', 'Impact, sans-serif')
  const lora = family('--font-lora', 'Georgia, serif')
  const inter = family('--font-inter', 'system-ui, sans-serif')
  await Promise.all([document.fonts.load(`100px ${anton}`), document.fonts.load(`italic 40px ${lora}`), document.fonts.load(`700 30px ${inter}`)]).catch(() => {})

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const persona = PERSONA[w.persona.id]

  ctx.fillStyle = GOLD
  ctx.fillRect(0, 0, W, H)

  // The slanted bars from the page, so the picture belongs to the same family.
  const bar = (x: number, y: number, len: number, alpha: number, colour: string) => {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate((-22 * Math.PI) / 180)
    ctx.globalAlpha = alpha
    ctx.fillStyle = colour
    roundRect(ctx, 0, 0, len, 150, 75)
    ctx.fill()
    ctx.restore()
  }
  bar(520, 300, 900, 0.16, INK)
  bar(700, 420, 700, 0.1, INK)
  bar(-260, 1960, 900, 0.5, '#FFF3A6')
  bar(-320, 1800, 640, 0.3, '#FFF3A6')

  ctx.fillStyle = INK
  ctx.textBaseline = 'alphabetic'
  ctx.font = `700 30px ${inter}`
  ctx.fillText('S T E L L A R   W R A P P E D', 80, 130)
  ctx.textAlign = 'right'
  ctx.fillText('B Y   V E I L', W - 80, 130)
  ctx.textAlign = 'left'

  ctx.font = `210px ${anton}`
  ctx.fillText('MY', 72, 380)
  ctx.fillText(String(w.year), 72, 580)
  ctx.font = `110px ${anton}`
  ctx.fillText('ON STELLAR', 76, 700)

  // The pass.
  const px = 70
  const py = 770
  const pw = W - 140
  const ph = 980
  ctx.fillStyle = INK
  roundRect(ctx, px + 18, py + 18, pw, ph, 46)
  ctx.fill()
  ctx.fillStyle = PAPER
  roundRect(ctx, px, py, pw, ph, 46)
  ctx.fill()
  ctx.lineWidth = 6
  ctx.strokeStyle = INK
  ctx.stroke()

  ctx.save()
  roundRect(ctx, px, py, pw, ph, 46)
  ctx.clip()
  ctx.fillStyle = INK
  ctx.fillRect(px, py, pw, 120)
  ctx.restore()
  ctx.fillStyle = GOLD
  ctx.font = `62px ${anton}`
  ctx.fillText(w.sample ? 'SAMPLE ACCOUNT' : 'I AM', px + 50, py + 84)

  ctx.fillStyle = INK
  const name = persona.name.toUpperCase()
  // The account's own picture sits to the right of the name; the sample has none.
  const tile = w.sample ? 0 : 170
  const nameSize = fit(ctx, name, 132, anton, pw - 100 - (tile ? tile + 30 : 0))
  ctx.font = `${nameSize}px ${anton}`
  ctx.fillText(name, px + 50, py + 270)
  if (tile) {
    const tx = px + pw - 50 - tile
    const ty = py + 150
    ctx.fillStyle = '#FFFFFF'
    roundRect(ctx, tx, ty, tile, tile, 26)
    ctx.fill()
    ctx.lineWidth = 6
    ctx.strokeStyle = INK
    ctx.stroke()
    const { color, cells } = identicon(w.address)
    const pad = 22
    const cell = (tile - pad * 2) / IDENTICON_GRID
    ctx.fillStyle = color
    // A hair of overlap, so no seams show between neighbouring cells.
    for (const c of cells) ctx.fillRect(tx + pad + c.x * cell, ty + pad + c.y * cell, cell + 0.6, cell + 0.6)
    ctx.fillStyle = INK
  }

  ctx.font = `italic 42px ${lora}`
  ctx.fillStyle = '#0F0F0FCC'
  wrap(ctx, persona.line, pw - 100).slice(0, 2).forEach((line, i) => ctx.fillText(line, px + 50, py + 340 + i * 56))

  const stats = headlineStats(w)
  const colW = (pw - 100) / 2
  stats.forEach((s, i) => {
    const x = px + 50 + (i % 2) * colW
    const y = py + 480 + Math.floor(i / 2) * 118
    ctx.fillStyle = '#0F0F0F8C'
    ctx.font = `700 24px ${inter}`
    ctx.fillText(s.label.toUpperCase().split('').join(' '), x, y)
    ctx.fillStyle = INK
    const size = fit(ctx, s.value.toUpperCase(), 78, anton, colW - 30)
    ctx.font = `${size}px ${anton}`
    ctx.fillText(s.value.toUpperCase(), x, y + 78)
  })

  ctx.setLineDash([16, 14])
  ctx.lineWidth = 5
  ctx.strokeStyle = '#0F0F0F66'
  ctx.beginPath()
  ctx.moveTo(px + 30, py + ph - 150)
  ctx.lineTo(px + pw - 30, py + ph - 150)
  ctx.stroke()
  ctx.setLineDash([])

  // A barcode, because it is a pass.
  let bx = px + 50
  ctx.fillStyle = INK
  for (let i = 0; bx < px + 420; i++) {
    const bw = [6, 3, 10, 4, 7, 3, 12, 5][i % 8]
    ctx.fillRect(bx, py + ph - 110, bw, 66)
    bx += bw + [6, 4, 8, 5, 4, 9, 4, 6][i % 8]
  }
  ctx.textAlign = 'right'
  ctx.font = `700 30px ${inter}`
  ctx.fillText('Get yours', px + pw - 50, py + ph - 82)
  ctx.font = `44px ${anton}`
  ctx.fillText('USEVEILAPP.XYZ/WRAPPED', px + pw - 50, py + ph - 36)
  ctx.textAlign = 'left'

  // Veil's three bars, bottom centre.
  const cx = W / 2
  ;[
    [104, 1],
    [80, 0.55],
    [56, 0.28],
  ].forEach(([len, alpha], i) => {
    ctx.globalAlpha = alpha
    ctx.fillStyle = INK
    roundRect(ctx, cx - len / 2, 1790 + i * 36, len, 22, 11)
    ctx.fill()
  })
  ctx.globalAlpha = 1

  return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no image'))), 'image/png'))
}
