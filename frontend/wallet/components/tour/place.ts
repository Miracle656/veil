/**
 * Where the tour's opening, its card and the page go for one stop: plain sums,
 * so they can be tested without a browser. All in pixels of the window.
 */

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** What is on the screen at one moment: the opening, its corners, the card and how far the page is scrolled. */
export interface Scene {
  hole: Box
  round: number
  card: { x: number; y: number; h: number }
  scroll: number
}

export interface Room {
  /** The window's size, without its scrollbar. */
  width: number
  height: number
  /** How far the page is scrolled, and how tall it is. */
  scroll: number
  page: number
  /** The card as wide as it is and as tall as its words need, up to `tallest`. */
  card: { w: number; h: number }
  /** What the tab bar or the phone's own edge takes at the foot. */
  foot: number
}

/** How far the opening stands off words and fields. Around what has a shape of its own, such as a button, it takes that shape. */
export const AIR = 14
/** The gold line stands this far outside the opening, on the dark: on gold it would not be seen. */
export const LINE = 4
/** The least the opening keeps from the window's edge, so its line is seen whole. */
const EDGE = LINE + 1
/** Between the opening and the card. */
const GAP = 16
const SIDE = 12

/** A phone on its side. Its card is one low strip, with the buttons beside the title. The same sizes are in app/styles/tour.css. */
export const isLow = (width: number, height: number) => width >= 560 && height <= 500
/** Room enough for the card to stand by the thing. On a phone it stays at the foot. */
export const isRoomy = (width: number, height: number) => width >= 640 && height > 500

/** What the page's own bar covers at the top: the phone's bar, or the switch that floats on a wide screen. */
const headOf = (width: number, height: number) => (width >= 1024 ? 78 : height <= 600 ? 68 : 80)

/** The least height a thing keeps above the card, however large the text in it is. */
const least = (height: number) => (height <= 500 ? 64 : 104)

/** How tall the card may be. Words that need more scroll in it. */
export const tallest = (width: number, height: number, foot: number, still = false): number =>
  height - foot - GAP - (still ? 74 : headOf(width, height) + least(height))

/** The height there is for a thing above the card. */
export const freeHeight = ({ width, height, card, foot }: Pick<Room, 'width' | 'height' | 'card' | 'foot'>): number =>
  height - foot - card.h - GAP - headOf(width, height)

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high))

/**
 * Where everything should be for a thing whose place in the window is `thing`
 * now. The card is always under the opening, right there or at a phone's foot,
 * so the two never cross on the way from one stop to the next. `corner` is the
 * thing's own, 0 when it has none. The page is scrolled only as far as the
 * thing needs, and `short` is how much taller the page has to be for that.
 */
export function sceneFor(thing: Box, corner: number, { still = false, snug = false }: { still?: boolean; snug?: boolean }, room: Room): Scene & { short: number } {
  const { width, height, scroll, page, card, foot } = room
  const head = still ? EDGE : headOf(width, height)
  const bottom = height - foot - card.h - GAP
  const air = corner > 0 ? 0 : AIR
  const above = snug ? 0 : air
  const h = thing.h + 2 * above

  let y = thing.y - above
  let to = scroll
  let short = 0
  if (!still) {
    const area = bottom - head
    const top = y + scroll
    const aim = h > area ? top - head : y >= head && y + h <= bottom ? scroll : top - head - (area - h) / 2
    short = Math.max(0, Math.ceil(aim - Math.max(0, page - height)))
    to = Math.max(0, aim)
    y = top - to
  }

  const left = clamp(thing.x - air, EDGE, width - EDGE)
  const top = clamp(y, EDGE, height - EDGE)
  const hole: Box = {
    x: left,
    y: top,
    w: clamp(thing.x + thing.w + air, left, width - EDGE) - left,
    h: Math.max(0, clamp(y + h, EDGE, bottom) - top),
  }

  // It lines up with an edge of the thing: the right one for something narrow on the right.
  const onRight = card.w > hole.w && hole.x + hole.w / 2 > width / 2

  return {
    hole,
    round: Math.min(corner || 24, hole.h / 2, hole.w / 2),
    card: isRoomy(width, height)
      ? { x: clamp(onRight ? hole.x + hole.w - card.w : hole.x, SIDE, Math.max(SIDE, width - card.w - SIDE)), y: hole.y + hole.h + GAP, h: card.h }
      : { x: (width - card.w) / 2, y: height - foot - card.h, h: card.h },
    scroll: Math.round(to),
    short,
  }
}

/** Starts slowly, is fast in the middle and lands long. */
export function ease(t: number): number {
  const u = 1 - (1 - t) ** 1.5
  return u < 0.5 ? 4 * u ** 3 : 1 - 4 * (1 - u) ** 3
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t

export function between(a: Scene, b: Scene, t: number): Scene {
  return {
    hole: { x: mix(a.hole.x, b.hole.x, t), y: mix(a.hole.y, b.hole.y, t), w: mix(a.hole.w, b.hole.w, t), h: mix(a.hole.h, b.hole.h, t) },
    round: mix(a.round, b.round, t),
    card: { x: mix(a.card.x, b.card.x, t), y: mix(a.card.y, b.card.y, t), h: mix(a.card.h, b.card.h, t) },
    scroll: mix(a.scroll, b.scroll, t),
  }
}

/** Whether two moments look the same, to the pixel. */
export const alike = (a: Scene, b: Scene): boolean =>
  [
    [a.hole.x, b.hole.x],
    [a.hole.y, b.hole.y],
    [a.hole.w, b.hole.w],
    [a.hole.h, b.hole.h],
    [a.card.x, b.card.x],
    [a.card.y, b.card.y],
    [a.card.h, b.card.h],
    [a.scroll, b.scroll],
  ].every(([p, q]) => Math.abs(p - q) < 1)

/** The dark over the whole window with the opening cut out of it, as an SVG path. */
export function shade({ hole: { x, y, w, h }, round: r }: Scene, width: number, height: number): string {
  const n = (v: number) => Math.round(v * 100) / 100
  const arc = (dx: number, dy: number) => `a${n(r)} ${n(r)} 0 0 1 ${n(dx)} ${n(dy)}`
  return (
    `M0 0H${n(width)}V${n(height)}H0Z` +
    `M${n(x + r)} ${n(y)}h${n(w - 2 * r)}${arc(r, r)}v${n(h - 2 * r)}${arc(-r, r)}h${n(-(w - 2 * r))}${arc(-r, -r)}v${n(-(h - 2 * r))}${arc(r, -r)}Z`
  )
}
