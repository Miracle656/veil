/**
 * Browser side of SEP-1 reads. Every `stellar.toml` for a domain the wallet
 * cannot know in advance (an anchor, a federation domain, an issuer typed on
 * "add asset by domain") is read through `/api/toml` on the wallet's own
 * origin, so `connect-src` stays a closed allowlist (#971, #705).
 *
 * Registered issuers are the exception: lib/issuerToml.ts reads their tomls
 * directly, against the closed `REGISTERED_ISSUER_ORIGINS` list in
 * middleware.js that lib/__tests__/csp.test.ts keeps in step with the registry.
 */

import { parse } from 'toml'

export const STELLAR_TOML_PROXY_PATH = '/api/toml'

/** Failure codes the route returns; see lib/stellarTomlProxy.ts. */
export class StellarTomlError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code === 'not_found' ? 'stellar.toml not found' : `stellar.toml unavailable (${code})`)
    this.name = 'StellarTomlError'
  }
}

/** Strips a scheme, path, port and trailing dot, and lower-cases. */
export function toTomlDomain(input: string): string {
  return input
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '')
    .toLowerCase()
}

/** Reads `domain`'s stellar.toml text through the wallet's own route. */
export async function fetchStellarToml(
  domain: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string> {
  const params = new URLSearchParams({ domain: toTomlDomain(domain) })
  const res = await fetchFn(`${STELLAR_TOML_PROXY_PATH}?${params}`, {
    signal,
    headers: { accept: 'text/plain' },
  })
  if (!res.ok) {
    let code = 'unreachable'
    try {
      const body = (await res.json()) as { error?: unknown }
      if (typeof body?.error === 'string') code = body.error
    } catch {
      // keep the generic code
    }
    throw new StellarTomlError(code, res.status)
  }
  return res.text()
}

/** Reads and parses `domain`'s stellar.toml through the wallet's own route. */
export async function resolveStellarToml<T = Record<string, unknown>>(
  domain: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<T> {
  return parse(await fetchStellarToml(domain, fetchFn, signal)) as T
}
