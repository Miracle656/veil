/**
 * Where the app sends its requests for the backend.
 *
 * The backend is hosted on Render. On 2026-12-09 it turned out that at least
 * one Nigerian mobile network cannot reach Render's servers at all: the
 * connection opens and then never completes. To a phone on that network the
 * backend looks dead. The home screen asks "is cash-out available?", gets no
 * answer, and hides Buy and Cash out; bills, the fee lookup and the activity
 * feed hang the same way. Everyone on another network is fine.
 *
 * The web wallet's address is reachable from those networks and carries a
 * proxy to the backend at `/api/wraith` (frontend/wallet, `lib/wraithProxy.ts`
 * holds the list of paths it will carry: a new backend path used here must be
 * added there too).
 *
 * The proxy is the second choice, not the first. The backend limits requests
 * per caller address, and everything arriving through the proxy shares the
 * proxy's address. So a phone that can reach the backend directly keeps doing
 * so, and only one that cannot is sent through the proxy.
 *
 * That choice is made by one cheap request before any real one, and then
 * every real request goes one way only. A request is never sent directly and
 * then again through the proxy: for an order, that would be two orders.
 */

/** The backend through the web wallet. Overridable per build. */
const DEFAULT_FALLBACK_URL = 'https://app.useveilapp.xyz/api/wraith';

type Route = 'direct' | 'proxy';

/**
 * How long an answer is trusted. A phone moves between Wi-Fi and mobile data,
 * so this is short: after it, the next request checks again.
 */
const REMEMBER_MS = 10 * 60_000;
/** How long the direct connection gets to show it works. */
const PROBE_TIMEOUT_MS = 3_500;
/** A route every deployment answers, quickly, without touching anything. */
const PROBE_PATH = '/offramp/availability';

const UNDER_TEST = typeof process !== 'undefined' && !!process.env['JEST_WORKER_ID'];

let route: Route = 'direct';
let decidedAt = 0;
let deciding: Promise<void> | null = null;

/** The backend's own address. Read when asked, so tests can set it late. */
export function wraithDirectUrl(): string {
  return process.env['EXPO_PUBLIC_WRAITH_URL']?.trim().replace(/\/+$/, '') ?? '';
}

function fallbackUrl(): string {
  const set = process.env['EXPO_PUBLIC_WRAITH_FALLBACK_URL']?.trim().replace(/\/+$/, '');
  return set || DEFAULT_FALLBACK_URL;
}

/**
 * Can this phone reach the backend directly?
 *
 * Any answer at all counts as yes, including an error status: an error is the
 * backend talking. Only no answer, a refused connection or one that hangs,
 * counts as no.
 */
async function directWorks(fetchImpl: typeof fetch): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetchImpl(`${wraithDirectUrl()}${PROBE_PATH}`, { signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Settle which way requests go. Safe to call before every request: the check
 * runs once, is shared by everyone waiting, and is repeated only after the
 * last answer has gone stale. Never rejects.
 */
export function wraithReady(fetchImpl?: typeof fetch): Promise<void> {
  // Unit tests hand their own fetch to the code under test and count its
  // calls. A request from here would be answered by their mocks and shift
  // every answer by one, so under a test runner the check only runs when a
  // test asks for it by passing a fetch.
  if (UNDER_TEST && !fetchImpl) return Promise.resolve();

  if (deciding) return deciding;
  if (decidedAt && Date.now() - decidedAt < REMEMBER_MS) return Promise.resolve();

  const doFetch = fetchImpl ?? globalThis.fetch;
  if (!wraithDirectUrl() || typeof doFetch !== 'function') return Promise.resolve();

  deciding = directWorks(doFetch)
    .then((works) => {
      route = works ? 'direct' : 'proxy';
      decidedAt = Date.now();
    })
    .finally(() => {
      deciding = null;
    });
  return deciding;
}

/**
 * The address to put in front of a backend path. Empty when no backend is
 * configured, which callers already treat as "feature not available".
 *
 * Call `await wraithReady()` first.
 */
export function wraithBase(): string {
  const direct = wraithDirectUrl();
  if (!direct) return '';
  return route === 'proxy' ? fallbackUrl() : direct;
}

/**
 * For code that is handed a backend address by its caller: wait for the
 * decision, then return the address to use. An address other than the
 * configured backend (a test server, say) is returned as it came.
 */
export async function routedWraithUrl(url: string): Promise<string> {
  const given = url.replace(/\/+$/, '');
  if (given !== wraithDirectUrl()) return given;
  await wraithReady();
  return wraithBase();
}

/** For tests: forget the decision. */
export function _resetWraithRouteForTests(): void {
  route = 'direct';
  decidedAt = 0;
  deciding = null;
}

// Start deciding as soon as the app loads, so the first real request rarely
// has to wait for it.
void wraithReady();
