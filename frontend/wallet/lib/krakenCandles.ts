/**
 * Server side of the perps chart route (app/api/perps/candles): Bitcoin's and
 * ether's recent prices from Kraken's public market data, which needs no key.
 *
 * Kraken sends no CORS headers, so a browser cannot read it. Asking from here
 * also means Kraken never sees who is looking, and one answer serves everyone
 * for half a minute.
 *
 * It is not an open proxy: the caller names one of Veil's markets and one of
 * the chart's periods, and anything else is refused without a request.
 */
import { CANDLE_INTERVALS, MAX_CANDLES, type Candle } from './perpsMarketData'
import { PERPS_MARKETS } from './perpsMarkets'

const OHLC_URL = 'https://api.kraken.com/0/public/OHLC'
const TIMEOUT_MS = 8_000
const FRESH_SECONDS = 30

/**
 * Kraken's answer as candles, oldest first: at most the newest MAX_CANDLES,
 * without periods in which nothing traded. A row is [time in seconds, open,
 * high, low, close, volume-weighted average, volume, trades].
 */
export function parseKrakenCandles(body: unknown): Candle[] {
  const { error, result } = (body ?? {}) as { error?: unknown; result?: Record<string, unknown> }
  if (Array.isArray(error) && error.length > 0) throw new Error(`Kraken refused: ${String(error[0])}`)
  // The pair is keyed by Kraken's own name for it, beside `last`.
  const rows = Object.entries(result ?? {}).find(([name]) => name !== 'last')?.[1]
  if (!Array.isArray(rows)) throw new Error('Kraken answered in an unexpected shape.')
  return rows
    .map((row: unknown): Candle => {
      const [seconds, open, high, low, close, average, volume, trades] = (Array.isArray(row) ? row : []).map(Number)
      return { time: seconds * 1000, open, high, low, close, average, volume, trades }
    })
    .filter((c) => Object.values(c).every(Number.isFinite) && c.average > 0)
    .sort((a, b) => a.time - b.time)
    .slice(-MAX_CANDLES)
}

const refuse = (status: number) => Response.json({ error: 'No prices.' }, { status, headers: { 'Cache-Control': 'no-store' } })

export async function serveCandles(requestUrl: string, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const asked = new URL(requestUrl).searchParams
  const pair = PERPS_MARKETS.find((m) => m.slug === asked.get('market'))?.chart.kraken
  const period = CANDLE_INTERVALS.find(({ ms }) => String(ms) === asked.get('interval'))
  if (!pair || !period) return refuse(404)

  try {
    const query = new URLSearchParams({ pair, interval: String(period.ms / 60_000) })
    const answer = await fetchImpl(`${OHLC_URL}?${query}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      next: { revalidate: FRESH_SECONDS },
    })
    if (!answer.ok) return refuse(502)
    return Response.json(parseKrakenCandles(await answer.json()), {
      headers: { 'Cache-Control': `public, max-age=${FRESH_SECONDS}, s-maxage=${FRESH_SECONDS}` },
    })
  } catch {
    return refuse(502)
  }
}
