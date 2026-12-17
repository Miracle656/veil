/**
 * Recent prices for the perps chart, for the markets whose prices come from
 * Kraken: ?market=btc&interval=900000. See lib/krakenCandles.ts.
 */
import { serveCandles } from '@/lib/krakenCandles'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request: Request): Promise<Response> {
  return serveCandles(request.url)
}
