/**
 * The rules for the backend proxy at `/api/wraith`, kept apart from the route
 * so they can be tested without a server.
 *
 * The proxy exists for browsers that cannot reach the backend's host (see
 * `wraithBase.ts`). It is deliberately narrow: it forwards the requests the
 * wallet itself makes and nothing else. The backend also has operator routes
 * and webhook receivers, and this site must not become a second way in to
 * those.
 */

/**
 * Backend paths the wallet and the Android app call. A path is allowed if it
 * equals one or sits under it. The app falls back to this proxy too (see
 * frontend/mobile/lib/wraithBase.ts), so a path only it uses belongs here.
 */
const ALLOWED_PREFIXES = [
  '/ngn',
  '/offramp',
  '/fees',
  '/transfers',
  '/accounts',
  '/nfts',
  '/names',
  '/price',
  '/liquidity_pools',
  '/discord/link',
] as const

export const PROXY_METHODS = new Set(['GET', 'POST', 'DELETE'])

/** Largest request body passed on. The backend's own limit is 100 kB. */
export const PROXY_MAX_BODY_BYTES = 100 * 1024

/** Request headers the backend needs. Everything else stays here. */
const FORWARD_REQUEST_HEADERS = ['content-type', 'accept', 'authorization', 'x-network', 'idempotency-key'] as const

/**
 * Turn the path segments of a proxy request into a backend path, or null when
 * the request is not one the proxy will carry.
 */
export function proxiedPath(segments: readonly string[]): string | null {
  if (segments.length === 0) return null
  // No empty, dot or encoded-separator segments: each of these is a way to
  // make a path that reads as allowed here and resolves somewhere else there.
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return null
    if (/[\\/?#]|%2f|%5c/i.test(segment)) return null
  }
  const path = '/' + segments.join('/')
  const allowed = ALLOWED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix + '/'))
  return allowed ? path : null
}

/** The headers to send on to the backend. */
export function forwardedHeaders(incoming: Headers): Headers {
  const out = new Headers()
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = incoming.get(name)
    if (value) out.set(name, value)
  }
  // Who the request is really from, for the backend's own records. The first
  // address in the list is the browser's; the rest are hops on the way here.
  const client = (incoming.get('x-forwarded-for') ?? '').split(',')[0]?.trim() || incoming.get('x-real-ip')
  if (client) out.set('x-forwarded-for', client)
  return out
}
