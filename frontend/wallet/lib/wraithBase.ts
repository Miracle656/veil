/**
 * Where the wallet sends its requests for the backend.
 *
 * The backend is hosted on Render. On 2026-12-09 it turned out that at least
 * one Nigerian mobile network cannot reach Render's servers at all: the
 * connection opens and then never completes, whatever name is asked for. To
 * someone on that network the backend looks dead, so bills, cash-out, buying
 * with naira and the fee lookup all hang, while everyone else is fine.
 *
 * The wallet's own address is reachable from those networks, so it carries a
 * proxy to the backend at `/api/wraith` (see `app/api/wraith/[...path]`).
 *
 * The proxy is the second choice, not the first. The backend limits requests
 * per caller address, and everything arriving through the proxy shares the
 * proxy's address. So a browser that can reach the backend directly keeps
 * doing so, and only one that cannot is sent through the proxy.
 *
 * That choice is made once, by a single cheap request, and then every real
 * request goes one way only. A request is never sent directly and then again
 * through the proxy: for an order, that would be two orders.
 */

/** The backend's own address, as configured at build time. Empty when there is none. */
export const WRAITH_DIRECT_URL = (process.env.NEXT_PUBLIC_WRAITH_URL ?? '').replace(/\/+$/, '')

/**
 * The same address, read when asked instead of when this file loads. In a
 * build the two are identical; code that sets the address after loading, as
 * some tests do, needs this one.
 */
function directUrl(): string {
  return (process.env.NEXT_PUBLIC_WRAITH_URL ?? '').replace(/\/+$/, '')
}

/** The same backend, reached through this site. */
export const WRAITH_PROXY_PATH = '/api/wraith'

type Route = 'direct' | 'proxy'

const STORE_KEY = 'veil_wraith_route'
/** How long a remembered answer is trusted. Networks change; this is not for ever. */
const REMEMBER_MS = 30 * 60_000
/** How long the direct connection gets to show it works. */
const PROBE_TIMEOUT_MS = 3_500
/** A route every deployment answers, quickly, without touching anything. */
const PROBE_PATH = '/offramp/availability'

const UNDER_TEST = typeof process !== 'undefined' && !!process.env.JEST_WORKER_ID

let route: Route = 'direct'
let decided: Promise<void> | null = null

function remembered(): Route | null {
  try {
    const raw = window.sessionStorage.getItem(STORE_KEY)
    if (!raw) return null
    const saved = JSON.parse(raw) as { route?: unknown; at?: unknown }
    if (saved.route !== 'direct' && saved.route !== 'proxy') return null
    if (typeof saved.at !== 'number' || Date.now() - saved.at > REMEMBER_MS) return null
    return saved.route
  } catch {
    return null
  }
}

function remember(value: Route): void {
  try {
    window.sessionStorage.setItem(STORE_KEY, JSON.stringify({ route: value, at: Date.now() }))
  } catch {
    // Storage can be unavailable; the answer still holds for this page.
  }
}

/**
 * Can this browser reach the backend directly?
 *
 * Any answer at all counts as yes, including an error status: an error is the
 * backend talking. Only no answer, a refused connection or one that hangs,
 * counts as no.
 */
async function directWorks(fetchImpl: typeof fetch): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    await fetchImpl(`${directUrl()}${PROBE_PATH}`, { signal: controller.signal, cache: 'no-store' })
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Settle which way requests go. Safe to call from anywhere, any number of
 * times; the check itself runs once. Never rejects.
 */
export function wraithReady(fetchImpl?: typeof fetch): Promise<void> {
  if (decided) return decided
  // Unit tests hand their own fetch to the code under test and count its
  // calls. An extra request from here would be answered by their mocks and
  // shift every answer by one, so under a test runner the check only runs
  // when a test asks for it by passing a fetch.
  if (UNDER_TEST && !fetchImpl) return Promise.resolve()
  const doFetch = fetchImpl ?? globalThis.fetch
  if (typeof window === 'undefined' || !directUrl() || typeof doFetch !== 'function') {
    decided = Promise.resolve()
    return decided
  }
  const known = remembered()
  if (known) {
    route = known
    decided = Promise.resolve()
    return decided
  }
  decided = directWorks(doFetch).then((works) => {
    route = works ? 'direct' : 'proxy'
    remember(route)
  })
  return decided
}

/**
 * The address to put in front of a backend path. Empty when no backend is
 * configured, which callers already treat as "feature not available".
 *
 * Synchronous on purpose, so it drops into the existing request code. Callers
 * that can wait should `await wraithReady()` first; ones that cannot get the
 * direct address until the check has finished.
 */
export function wraithBase(): string {
  const direct = directUrl()
  if (!direct) return ''
  return route === 'proxy' ? WRAITH_PROXY_PATH : direct
}

/** For tests: forget the decision. */
export function _resetWraithRouteForTests(): void {
  route = 'direct'
  decided = null
}

// Start deciding as soon as the wallet loads, so the first real request rarely
// has to wait for it.
if (typeof window !== 'undefined') void wraithReady()
