/**
 * What this browser remembers of the DeFi tour, and whether now is a time to
 * start it. The words are in lib/defiTour.ts, which only an open tour loads.
 *
 * The main tour, on Home, starts by itself once: after the first change to DeFi
 * a person makes with the switch. A page's own starts by itself on the first
 * visit, and only for somebody who went through the main one to its end.
 * What a page shows in its own place, such as "Closed for now", has a tour of
 * its own: seeing that one does not count as seeing the page's. Skipping it is
 * a no, and "Show me around" (components/tour/ShowAround.tsx) starts any of them
 * again.
 */
import { txActive } from './txState'
import { walletSession } from './walletStorage'

/** Where there is a tour, and what it is a tour of. */
export const TOUR_PLACES = {
  home: 'DeFi',
  'cross-chain': 'Cross-chain',
  pools: 'Liquidity pools',
  yield: 'Yield',
  perps: 'Perps',
  'agent-limits': 'Agent limits',
} as const

export type TourPlace = keyof typeof TOUR_PLACES
/** The main tour, as far as it went. */
export type MainTour = 'started' | 'skipped' | 'finished'

export const MAIN_TOUR_KEY = 'veil_defi_tour'
export const PAGE_TOURS_KEY = 'veil_defi_tour_pages'

/** What storage would not take, so that where it is blocked nothing starts twice while the page is open. */
const memory = new Map<string, string>()

function read(key: string): string | null {
  try {
    const stored = localStorage.getItem(key)
    if (stored !== null) return stored
  } catch {
    // Blocked: only this page knows.
  }
  return memory.get(key) ?? null
}

function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
    memory.delete(key)
  } catch {
    // It works all the same, and is not remembered.
    memory.set(key, value)
  }
}

const pagesShown = () => (read(PAGE_TOURS_KEY) ?? '').split(',').filter(Boolean)

/** What is remembered as shown. `data-tour-instead` marks a notice that stands where the page's own screen would be. */
const shownAs = (place: TourPlace) => (document.querySelector('[data-tour-instead]') ? `${place}-notice` : place)

/** Whether the tour of `place` may start by itself. `switched`: the last change of mode here was to DeFi (lib/walletMode.ts). */
export function startsByItself(place: TourPlace, switched: boolean): boolean {
  if (place === 'home') return switched && read(MAIN_TOUR_KEY) === null
  const shown = pagesShown()
  return read(MAIN_TOUR_KEY) === 'finished' && !shown.includes(place) && !shown.includes(shownAs(place))
}

/** Called when a tour opens: from now on it does not start by itself. */
export function tourShown(place: TourPlace): void {
  if (place === 'home') {
    if (read(MAIN_TOUR_KEY) === null) keep(MAIN_TOUR_KEY, 'started')
  } else if (!pagesShown().includes(shownAs(place))) keep(PAGE_TOURS_KEY, [...pagesShown(), shownAs(place)].join(','))
}

/** Called when it ends. Somebody who saw the main one to its end once stays so. */
export function tourEnded(place: TourPlace, how: 'finished' | 'skipped'): void {
  if (place === 'home' && read(MAIN_TOUR_KEY) !== 'finished') keep(MAIN_TOUR_KEY, how)
}

/** A dialog on the page that is open. The menu of a phone is always there, and inert while it is closed. */
export const openDialog = () =>
  document.querySelector('dialog[open]:not([data-tour-dialog]), [role="dialog"]:not([inert], [inert] *, dialog)')

/**
 * Whether something is in progress that a tour must not cover. A screen says so
 * with `data-tour-hold`: while it sends or signs, or waits for an answer. With
 * the value "self", for something left from before that may stay a long time, no
 * tour starts by itself, but one that is asked for does.
 */
export const somethingInProgress = (asked = false) =>
  txActive() || openDialog() !== null || document.querySelector(asked ? '[data-tour-hold]:not([data-tour-hold="self"])' : '[data-tour-hold]') !== null

/** Whether a tour may start by itself on the page as it was opened: not from a link that asks for something, nor while locked. */
export const openedPlainly = () => window.location.search === '' && walletSession.getItem('invisible_wallet_address') !== null
