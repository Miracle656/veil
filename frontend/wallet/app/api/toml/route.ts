/**
 * `GET /api/toml?domain=<hostname>` — a domain's SEP-1 stellar.toml, fetched
 * from the wallet's own origin so `connect-src` never has to open up (#971).
 * The SSRF rules live in lib/stellarTomlProxy.ts.
 */

import { serveStellarToml } from '@/lib/stellarTomlProxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request: Request): Promise<Response> {
  return serveStellarToml(request.url)
}
