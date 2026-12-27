/** What the Swap page's styles hold to, and its tab. jsdom draws no styles, so they are read as they are written. */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8')
const swap = read('app/styles/swap.css')

// Breaks: two quick presses on "Review swap" are one press on it and one on the check's button that came in its place.
it('takes no press on the buttons of a step in the half second after it came', () => {
  expect(swap).toContain('@keyframes veil-wake { from { pointer-events: none; } to { pointer-events: auto; } }')
  expect(swap).toContain('.veil-swap .veil-form__go { animation: veil-wake 500ms steps(1, end); }')
  // With less motion too: nothing of it is seen.
  const still = swap.slice(swap.indexOf('prefers-reduced-motion'))
  expect(still).not.toContain('veil-form__go')
})

it('nor on what fills in an amount, in the half second after a step or the list of coins to pay with lay over it', () => {
  const closed = '.veil-swap form > div:first-of-type:not(:has(.vw-assetmenu))'
  expect(swap).toContain(`${closed} > .veil-form__picks,\n${closed} ~ .veil-swap__turn { animation: veil-wake 500ms steps(1, end); }`)
  // The first block of the form is the one with that list.
  expect(read('app/swap/page.tsx')).toMatch(/<h2 className="sr-only">Your swap<\/h2>\s+<div>\s+<div className="veil-form__line">\s+<label htmlFor="swap-amount">You pay/)
})

it('the form stands beside the title from 850 on, which is what a window of 1190 leaves beside the menu and a scrollbar', () => {
  const px = (path: string, rule: RegExp) => Number(rule.exec(read(path))?.[1])
  const menu = px('app/styles/shell.css', /\.veil-sidebar \{ width: (\d+)px/)
  const bar = px('app/globals.css', /::-webkit-scrollbar\s*\{ width: (\d+)px/)
  const from = px('app/styles/swap.css', /@container \(min-width: (\d+)px\) \{\s*\.veil-swap \.veil-job \{[^}]*grid-template-areas: 'words form' 'side form'/)
  // The page keeps 40 free at either side.
  expect(1190 - menu - 2 * 40 - bar).toBeGreaterThanOrEqual(from)
  // Each rule of the page is for one of the two.
  const widths = [...swap.matchAll(/^@container \((min|max)-width: (8\d\d)px\)/gm)].map(([, which, px]) => Number(px) + (which === 'max' ? 1 : 0))
  expect(new Set(widths)).toEqual(new Set([from]))
})

// Breaks: on an iPhone in Safari the button "Review swap" is under the page's bar, and the title jumps as Safari's bars go.
it("has its title in one line in a phone's browser, whatever the browser's own bars do", () => {
  const phone = /@media \(max-width: 699px\) and \(max-device-height: 960px\) and \(display-mode: browser\) \{([^@]*)\n\}/.exec(swap)?.[1]
  expect(phone).toContain('.veil-swap .veil-job .veil-shout > span { display: inline; }')
  // The longest title, "Swap USDT0 for CETES", is as wide as its letters are tall 9.9 times over.
  expect(Number(/font-size: (\d+)cqi; white-space: nowrap/.exec(phone ?? '')?.[1]) * 9.9).toBeLessThan(100)
  expect(read('app/swap/page.tsx')).toContain("if (from.length > 5 || to.length > 5) return <Shout lines={['Swap', 'coins *']}")
})

it('says how far the price may drop on a line of its own, so that the least stands beside its name', () => {
  expect(swap).toContain('.veil-swap__terms dd.veil-form__aside { flex: 1 0 100%; font-weight: 400; }')
})

it('names its tab', () => {
  expect(read('app/swap/layout.tsx')).toContain("metadata: Metadata = { title: 'Swap | Veil' }")
})
