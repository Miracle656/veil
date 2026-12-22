/**
 * Server side of the SEP-1 route (app/api/toml).
 *
 * The wallet reads `stellar.toml` from domains it cannot know in advance: an
 * anchor the user types for SEP-24, the domain half of a federation address,
 * an issuer domain on "add asset by domain". `connect-src` is a closed
 * allowlist (#705, audit H1), so the browser cannot fetch those itself, and it
 * must stay closed — the signer secret lives in sessionStorage. This route
 * fetches the toml from the wallet's own origin instead, the same way
 * lib/issuerLogoProxy.ts serves issuer logos (#971).
 *
 * The domain is untrusted input and the fetch runs inside the deploy
 * environment, so this is written as an SSRF boundary:
 *
 *  - The caller names a hostname only. Scheme, path, port, userinfo and IP
 *    literals are refused, and the URL is always built here as
 *    `https://<domain>/.well-known/stellar.toml`. No caller-supplied URL is
 *    ever fetched.
 *  - Every address the hostname resolves to must be public. The check runs in
 *    the socket's own DNS lookup, so the address that is checked is the one
 *    that is connected to (no resolve-then-fetch rebinding window), and it
 *    applies again on each redirect hop.
 *  - The body is capped at SEP-1's 100 KB and the whole read at a few seconds.
 *  - Results are cached per domain. Errors come back as a fixed
 *    `{ "error": <code> }` shape; upstream status text, bodies and URLs are
 *    never echoed, and nothing here logs.
 */

import { lookup as dnsLookup, type LookupAddress } from 'dns'
import { request as httpsRequest } from 'https'
import { BlockList, isIP } from 'net'

/** SEP-1: "the stellar.toml file must not exceed 100KB". */
export const MAX_TOML_BYTES = 100 * 1024
export const TOML_FETCH_TIMEOUT_MS = 8_000
/** Same cadence as issuer metadata (lib/issuerToml.ts refreshes daily). */
export const TOML_CACHE_TTL_MS = 24 * 60 * 60 * 1000
/** Failures are remembered briefly so a bad domain is not hammered. */
export const TOML_ERROR_CACHE_TTL_MS = 60 * 1000
const MAX_CACHE_ENTRIES = 500
const MAX_REDIRECTS = 3
const TOML_PATH = '/.well-known/stellar.toml'

export type TomlErrorCode =
  | 'invalid_domain'
  | 'forbidden_address'
  | 'not_found'
  | 'too_large'
  | 'upstream_error'
  | 'unreachable'

const ERROR_STATUS: Record<TomlErrorCode, number> = {
  invalid_domain: 400,
  forbidden_address: 403,
  not_found: 404,
  too_large: 502,
  upstream_error: 502,
  unreachable: 502,
}

export class TomlFetchError extends Error {
  constructor(readonly code: TomlErrorCode) {
    super(code)
    this.name = 'TomlFetchError'
  }
}

// ── Domain validation ─────────────────────────────────────────────────────────

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/
const RESERVED_SUFFIXES = ['localhost', 'local', 'internal', 'localdomain', 'home.arpa', 'arpa', 'invalid', 'test', 'example']

/**
 * Returns the hostname to fetch, or null when `input` is anything other than a
 * bare public DNS name. Deliberately strict: no trimming of a scheme or path
 * (the caller normalises first), so a value carrying one is refused rather than
 * quietly rewritten.
 */
export function validateTomlDomain(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null
  const domain = input.toLowerCase().replace(/\.$/, '')
  if (domain.length === 0 || domain.length > 253) return null
  if (isIP(domain) !== 0) return null
  const labels = domain.split('.')
  if (labels.length < 2) return null
  if (!labels.every(label => LABEL.test(label))) return null
  // An all-numeric last label is never a real TLD; it is how `127.1` or
  // `0x7f.1`-style IPv4 shorthands slip past an isIP check.
  if (/^[0-9]+$/.test(labels[labels.length - 1])) return null
  if (labels.some(label => label.startsWith('0x') && /^0x[0-9a-f]*$/.test(label))) return null
  if (RESERVED_SUFFIXES.some(suffix => domain === suffix || domain.endsWith(`.${suffix}`))) return null
  return domain
}

// ── Address policy ────────────────────────────────────────────────────────────

const blocked = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, incl. the cloud metadata service
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48],
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments (Teredo, ORCHID, …)
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4 can embed any IPv4, private included
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv6')
}

/** True only for a unicast address on the public internet. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !blocked.check(address, 'ipv4')
  if (family !== 6) return false
  const lower = address.toLowerCase()
  // IPv4-mapped / -compatible forms are judged by the IPv4 address inside.
  const mapped = lower.match(/^::(?:ffff(?::0{1,4})?:)?(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (mapped) return isPublicAddress(mapped[1])
  const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16)
    const lo = parseInt(mappedHex[2], 16)
    return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  if (lower.startsWith('::ffff:')) return false
  return !blocked.check(address, 'ipv6')
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void

/**
 * A `dns.lookup` replacement for the socket: resolves every address and
 * refuses the connection if any of them is non-public. Refusing on *any*
 * rather than filtering keeps a mixed answer from racing to a private one.
 */
export function publicOnlyLookup(
  hostname: string,
  options: { all?: boolean; family?: number } | number | undefined,
  callback: LookupCallback,
  resolve: typeof dnsLookup = dnsLookup,
): void {
  const opts = typeof options === 'object' && options !== null ? options : {}
  resolve(hostname, { all: true, family: opts.family ?? 0 }, (err, addresses) => {
    if (err) return callback(err, [])
    const list = addresses as LookupAddress[]
    if (list.length === 0 || !list.every(entry => isPublicAddress(entry.address))) {
      const refused = new TomlFetchError('forbidden_address') as TomlFetchError & NodeJS.ErrnoException
      refused.code = 'forbidden_address'
      return callback(refused, [])
    }
    if (opts.all) return callback(null, list)
    return callback(null, list[0].address, list[0].family)
  })
}

// ── Fetching ──────────────────────────────────────────────────────────────────

export interface TomlFetchResult {
  status: number
  /** Set for 3xx answers. */
  location?: string
  /** Set for 2xx answers. */
  body?: string
}

export type TomlFetcher = (domain: string, signal: AbortSignal) => Promise<TomlFetchResult>

/** One GET of `https://<domain>/.well-known/stellar.toml`, never redirected. */
export const httpsTomlFetcher: TomlFetcher = (domain, signal) =>
  new Promise<TomlFetchResult>((resolve, reject) => {
    const req = httpsRequest(
      {
        host: domain,
        servername: domain,
        port: 443,
        path: TOML_PATH,
        method: 'GET',
        headers: { accept: 'text/plain, application/toml, */*;q=0.1', 'user-agent': 'veil-wallet-sep1' },
        lookup: publicOnlyLookup as never,
        signal,
      },
      res => {
        const status = res.statusCode ?? 0
        if (status < 200 || status >= 300) {
          res.resume()
          resolve({ status, location: typeof res.headers.location === 'string' ? res.headers.location : undefined })
          return
        }
        const declared = Number(res.headers['content-length'])
        if (Number.isFinite(declared) && declared > MAX_TOML_BYTES) {
          res.destroy()
          reject(new TomlFetchError('too_large'))
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.byteLength
          if (size > MAX_TOML_BYTES) {
            res.destroy()
            reject(new TomlFetchError('too_large'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', () => reject(new TomlFetchError('unreachable')))
      },
    )
    req.on('error', err => {
      reject(err instanceof TomlFetchError ? err : (err as NodeJS.ErrnoException).code === 'forbidden_address'
        ? new TomlFetchError('forbidden_address')
        : new TomlFetchError('unreachable'))
    })
    req.end()
  })

/**
 * Fetches a domain's toml, following at most a few redirects. A redirect may
 * only move to another valid hostname, over HTTPS, on the default port, at the
 * same SEP-1 path — so a hop can never turn into a fetch of an arbitrary URL.
 */
export async function fetchStellarTomlText(
  domain: string,
  fetcher: TomlFetcher = httpsTomlFetcher,
  timeoutMs = TOML_FETCH_TIMEOUT_MS,
): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let host = domain
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let result: TomlFetchResult
      try {
        result = await fetcher(host, controller.signal)
      } catch (err) {
        throw err instanceof TomlFetchError ? err : new TomlFetchError('unreachable')
      }
      if (result.status >= 200 && result.status < 300) {
        const body = result.body ?? ''
        if (Buffer.byteLength(body, 'utf8') > MAX_TOML_BYTES) throw new TomlFetchError('too_large')
        return body
      }
      if (result.status >= 300 && result.status < 400) {
        host = redirectHost(result.location, host)
        continue
      }
      throw new TomlFetchError(result.status === 404 ? 'not_found' : 'upstream_error')
    }
    throw new TomlFetchError('upstream_error')
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

function redirectHost(location: string | undefined, from: string): string {
  if (!location) throw new TomlFetchError('upstream_error')
  let next: URL
  try {
    next = new URL(location, `https://${from}${TOML_PATH}`)
  } catch {
    throw new TomlFetchError('upstream_error')
  }
  const host = validateTomlDomain(next.hostname)
  if (
    next.protocol !== 'https:' ||
    next.port !== '' ||
    next.username !== '' ||
    next.password !== '' ||
    next.pathname !== TOML_PATH ||
    !host
  ) {
    throw new TomlFetchError('upstream_error')
  }
  return host
}

// ── Route ─────────────────────────────────────────────────────────────────────

interface CacheEntry {
  expiresAt: number
  body?: string
  error?: TomlErrorCode
}

const sharedCache = new Map<string, CacheEntry>()

/** Test hook. */
export function clearTomlProxyCache(): void {
  sharedCache.clear()
}

export interface StellarTomlRouteDeps {
  fetcher?: TomlFetcher
  now?: () => number
  cache?: Map<string, CacheEntry>
}

function remember(cache: Map<string, CacheEntry>, domain: string, entry: CacheEntry): void {
  cache.delete(domain)
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(domain, entry)
}

function errorResponse(code: TomlErrorCode): Response {
  return new Response(JSON.stringify({ error: code }), {
    status: ERROR_STATUS[code],
    headers: {
      'content-type': 'application/json',
      'cache-control': code === 'invalid_domain' ? 'public, max-age=3600' : 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

function tomlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=3600',
      'x-content-type-options': 'nosniff',
      // Opened directly from this origin it is inert text, never a document.
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
    },
  })
}

export async function serveStellarToml(requestUrl: string, deps: StellarTomlRouteDeps = {}): Promise<Response> {
  const params = new URL(requestUrl).searchParams
  const domain = params.getAll('domain').length === 1 ? validateTomlDomain(params.get('domain')) : null
  if (!domain) return errorResponse('invalid_domain')

  const now = deps.now ?? Date.now
  const cache = deps.cache ?? sharedCache
  const cached = cache.get(domain)
  if (cached && cached.expiresAt > now()) {
    return cached.body !== undefined ? tomlResponse(cached.body) : errorResponse(cached.error ?? 'unreachable')
  }

  try {
    const body = await fetchStellarTomlText(domain, deps.fetcher)
    remember(cache, domain, { body, expiresAt: now() + TOML_CACHE_TTL_MS })
    return tomlResponse(body)
  } catch (err) {
    const code = err instanceof TomlFetchError ? err.code : 'unreachable'
    remember(cache, domain, { error: code, expiresAt: now() + TOML_ERROR_CACHE_TTL_MS })
    return errorResponse(code)
  }
}
