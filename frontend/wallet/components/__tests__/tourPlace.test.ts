/** Where the tour's opening, card and page go (components/tour/place.ts), at every size a wallet is used in. */
import { AIR, LINE, alike, between, ease, freeHeight, sceneFor, tallest, type Box, type Room } from '../tour/place'

const meets = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

const windows = [
  { width: 320, height: 568, card: { w: 296, h: 300 } },
  { width: 390, height: 844, card: { w: 366, h: 290 } },
  { width: 568, height: 320, card: { w: 544, h: 160 } },
  { width: 844, height: 390, card: { w: 820, h: 140 } },
  { width: 820, height: 1180, card: { w: 480, h: 360 } },
  { width: 1024, height: 768, card: { w: 480, h: 340 } },
  // With text at 200% the words want more than the window has.
  { width: 1280, height: 720, card: { w: 960, h: 900 } },
  { width: 1440, height: 900, card: { w: 480, h: 360 } },
  { width: 1920, height: 1080, card: { w: 480, h: 360 } },
]
const PAGE = 3000

describe.each(windows)('in a window of $width by $height', ({ width, height, card: { w, h: wanted } }) => {
  const foot = width < 1024 && height > 500 ? 76 : 12
  /** As tall as the tour lets it be. */
  const cardFor = (still = false) => ({ w, h: Math.min(wanted, tallest(width, height, foot, still)) })
  const card = cardFor()
  const room = (more: Partial<Room> = {}): Room => ({ width, height, card, foot, scroll: 0, page: PAGE, ...more })
  const things: Box[] = [100, 700, 1500, 2700, 2900].flatMap((y) => [
    { x: 20, y, w: width - 40, h: 60 },
    { x: width > 1000 ? width - 480 : 20, y, w: Math.min(440, width - 40), h: 90 },
  ])

  // Breaks: the card lies over the very thing it explains, or either leaves the window.
  it.each(things)('keeps the card off a thing at $x, $y, and both in the window', (thing) => {
    const { hole, card: at, scroll, short } = sceneFor(thing, 0, {}, room())
    expect(meets(hole, { ...at, ...card })).toBe(false)
    expect(hole.h).toBeGreaterThan(40)
    // Nothing of it is cut off at the side, and the line round it is in the window too.
    expect(hole.x).toBeLessThanOrEqual(thing.x)
    expect(hole.x + hole.w).toBeGreaterThanOrEqual(thing.x + thing.w)
    expect(hole.x - LINE).toBeGreaterThanOrEqual(0)
    for (const [box, name] of [[hole, 'hole'], [{ ...at, ...card }, 'card']] as const) {
      expect([name, box.x >= 0, box.y >= 0, box.x + box.w <= width, box.y + box.h <= height]).toEqual([name, true, true, true, true])
    }
    // The page can be scrolled there.
    expect(scroll).toBeLessThanOrEqual(PAGE - height + short)
    expect(scroll).toBeGreaterThanOrEqual(0)
    // The opening is where the thing will be.
    expect(hole.y).toBeCloseTo(thing.y - AIR - scroll, 0)
  })

  it('does not move the page for what stays put, and does not cover it', () => {
    const { hole, card: at, scroll } = sceneFor({ x: width / 2 - 70, y: 12, w: 140, h: 42 }, 100, { still: true }, room({ scroll: 640, card: cardFor(true) }))
    expect(scroll).toBe(640)
    expect(hole.h).toBe(42)
    expect(meets(hole, { ...at, ...cardFor(true) })).toBe(false)
  })

  // Breaks: for a moment the card covers the very thing the eye follows.
  it('never slides the card over the opening, from any thing to any other', () => {
    const scenes = things.map((thing) => sceneFor(thing, 0, {}, room()))
    for (const from of scenes) {
      for (const to of scenes) {
        for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
          const { hole, card: at } = between(from, to, t)
          expect(meets(hole, { ...at, w })).toBe(false)
          expect(at.y + at.h).toBeLessThanOrEqual(height)
        }
      }
    }
  })

  it('grows for a longer last card without leaving the window', () => {
    const [thing] = things
    const short = sceneFor(thing, 0, {}, room({ card: { w, h: card.h / 2 } }))
    const long = sceneFor(thing, 0, {}, room())
    for (const t of [0, 0.1, 0.5, 0.9, 1]) {
      const { card: at } = between(short, long, t)
      expect(at.y + at.h).toBeLessThanOrEqual(height - foot + 0.01)
    }
  })

  it('shows the top of a thing too tall for the room', () => {
    const { hole, card: at } = sceneFor({ x: 20, y: 900, w: width - 40, h: 1500 }, 0, {}, room())
    expect(meets(hole, { ...at, ...card })).toBe(false)
    expect(hole.h).toBeLessThanOrEqual(freeHeight(room()))
  })
})

it('scrolls only when the thing is not in view', () => {
  const room: Room = { width: 390, height: 844, card: { w: 366, h: 290 }, foot: 76, scroll: 500, page: PAGE }
  expect(sceneFor({ x: 20, y: 200, w: 350, h: 80 }, 0, {}, room).scroll).toBe(500)
  expect(sceneFor({ x: 20, y: 700, w: 350, h: 80 }, 0, {}, room).scroll).toBeGreaterThan(500)
})

it('leaves out the lines between rows', () => {
  const room: Room = { width: 1440, height: 900, card: { w: 480, h: 340 }, foot: 12, scroll: 0, page: PAGE }
  expect(sceneFor({ x: 800, y: 300, w: 500, h: 76 }, 0, { snug: true }, room).hole).toMatchObject({ y: 300, h: 76 })
})

it('stands by the thing from a tablet up, lined up with it, and at the foot of a phone', () => {
  const thing = { x: 40, y: 300, w: 600, h: 60 }
  const tablet: Room = { width: 820, height: 1180, card: { w: 480, h: 300 }, foot: 76, scroll: 0, page: PAGE }
  const near = sceneFor(thing, 0, {}, tablet)
  expect(near.card.x).toBe(near.hole.x)
  expect(near.card.y - (near.hole.y + near.hole.h)).toBe(16)
  // Something narrow on the right: their right edges meet.
  const right = sceneFor({ x: 500, y: 300, w: 280, h: 60 }, 0, {}, tablet)
  expect(right.card.x + 480).toBe(right.hole.x + right.hole.w)
  expect(sceneFor({ ...thing, w: 310 }, 0, {}, { ...tablet, width: 390, height: 844, card: { w: 366, h: 300 } }).card.y).toBe(844 - 76 - 300)
})

it('takes the shape of what has one, and gives words air', () => {
  const room: Room = { width: 1440, height: 900, card: { w: 480, h: 340 }, foot: 12, scroll: 0, page: PAGE }
  const thing = { x: 300, y: 300, w: 200, h: 50 }
  expect(sceneFor(thing, 25, {}, room)).toMatchObject({ hole: thing, round: 25 })
  expect(sceneFor(thing, 0, {}, room).hole).toEqual({ x: 300 - AIR, y: 300 - AIR, w: 200 + 2 * AIR, h: 50 + 2 * AIR })
})

it('starts slowly, is fast in the middle, and lands long', () => {
  expect([ease(0), ease(1)]).toEqual([0, 1])
  const speed = (t: number) => (ease(t + 0.01) - ease(t)) / 0.01
  expect(speed(0)).toBeLessThan(0.2)
  expect(speed(0.37)).toBeGreaterThan(2)
  expect(1 - ease(0.7)).toBeLessThan(0.05)
  const a = sceneFor({ x: 20, y: 100, w: 300, h: 60 }, 0, {}, { width: 390, height: 844, card: { w: 366, h: 290 }, foot: 12, scroll: 0, page: PAGE })
  expect(alike(between(a, { ...a, scroll: 300 }, 1), { ...a, scroll: 300 })).toBe(true)
})
