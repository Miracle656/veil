// Copied from frontend/wallet/lib/perpsMarketData.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from './onPhone'
/**
 * What the perps screen shows around a market itself: the asset's recent
 * prices for the chart, and the market's recent trades.
 *
 * XLM's chart comes from Stellar's own exchange on mainnet: XLM/USDC trades,
 * grouped by Horizon into periods. Bitcoin and ether have no deep market on
 * Stellar, so theirs are the prices Reflector publishes on Stellar testnet
 * every five minutes, its average over major exchanges (lib/reflectorHistory.ts).
 * The testnet markets have no price history of their own, and the testnet
 * exchange trades at made-up prices. Trades never use the chart: they use the
 * price guard's price (lib/perps.ts).
 *
 * The chart draws each period's average price, not its open, high, low and
 * close. On 16 December 2026 a third of the 15-minute periods on Stellar's
 * exchange had a low more than 10% under the day's prices: small trades
 * against stale offers. Candles drawn from those show the stray trades, not
 * the market.
 */
import { rpc as SorobanRpc, scValToNative, type xdr } from '@stellar/stellar-sdk'

import { USDC_MAINNET_ISSUER } from './assets'
import { NETWORKS } from './network'
import { ifListed, type Listing } from './perps'
import type { PerpsMarketInfo } from './perpsMarkets'
import { ReflectorRecords, rpcEntries } from './reflectorHistory'

// ---- The chart: an asset's prices by period ----

/** A period on the chart. */
export interface PricePoint {
  /** When the period starts, in Unix milliseconds. */
  time: number
  /** The period's average price, in US dollars. */
  average: number
  /** How much of the asset traded in the period, and in how many trades: null where the source does not say. */
  volume: number | null
  trades: number | null
}

/** A period of trades on Stellar's exchange, as Horizon groups them. */
export interface Candle extends PricePoint {
  open: number
  high: number
  low: number
  close: number
  /** The volume-weighted average price of the period's trades. */
  average: number
  volume: number
  trades: number
}

export const HOUR_MS = 60 * 60_000
export const DAY_MS = 24 * HOUR_MS
/** The periods a chart can offer. */
export const CANDLE_INTERVALS = [
  { label: '5m', ms: 5 * 60_000 },
  { label: '15m', ms: 15 * 60_000 },
  { label: '1h', ms: HOUR_MS },
  { label: '1D', ms: DAY_MS },
] as const

/** The periods a market's chart offers. Reflector's records reach back two days: too short to draw days. */
export function periodsFor(market: PerpsMarketInfo): readonly { label: string; ms: number }[] {
  return market.chart.source === 'reflector' ? CANDLE_INTERVALS.filter((p) => p.ms < DAY_MS) : CANDLE_INTERVALS
}

/** What a market's chart shows, in words; `line` is its last day, as a line of the DeFi pages draws it. */
export function chartWords({ code, chart }: PerpsMarketInfo): { about: string; drawing: string; none: string; line: string } {
  if (chart.source === 'reflector') {
    return {
      about: `${code}’s average price on major exchanges, published on Stellar testnet by Reflector every 5 minutes.`,
      drawing: `${code}’s average price on major exchanges, from Reflector`,
      none: `Reflector has published no ${code} prices in this stretch.`,
      line: `${code}’s last day on major exchanges, from Reflector`,
    }
  }
  return {
    about: `${chart.pair} average trade price on ${chart.venue}.`,
    drawing: `${code}’s average price on ${chart.venue}`,
    none: `No trades on ${chart.venue} in this stretch.`,
    line: `${code}’s last day on ${chart.venue}`,
  }
}

const MAINNET_HORIZON = 'https://horizon.stellar.org'
/** The most periods the chart draws, and the most Horizon gives in one answer. */
export const MAX_CANDLES = 200

/** Horizon's trade aggregations for XLM against Circle's USDC on mainnet, newest first. */
export function candlesUrl(intervalMs: number, limit = MAX_CANDLES): string {
  const query = new URLSearchParams({
    base_asset_type: 'native',
    counter_asset_type: 'credit_alphanum4',
    counter_asset_code: 'USDC',
    counter_asset_issuer: USDC_MAINNET_ISSUER,
    resolution: String(intervalMs),
    limit: String(limit),
    order: 'desc',
  })
  return `${MAINNET_HORIZON}/trade_aggregations?${query}`
}

/** Horizon's answer as candles, oldest first. Periods without trades are absent. */
export function parseCandles(body: unknown): Candle[] {
  const records = (body as { _embedded?: { records?: unknown } } | null)?._embedded?.records
  if (!Array.isArray(records)) throw new Error('Stellar’s exchange answered in an unexpected shape.')
  return records
    .map((raw) => {
      const r = (raw ?? {}) as Record<string, unknown>
      return {
        time: Number(r.timestamp),
        open: Number(r.open),
        high: Number(r.high),
        low: Number(r.low),
        close: Number(r.close),
        average: Number(r.avg),
        volume: Number(r.base_volume),
        trades: Number(r.trade_count),
      }
    })
    .filter((c) => [c.time, c.open, c.high, c.low, c.close, c.average, c.volume].every(Number.isFinite) && c.average > 0)
    .sort((a, b) => a.time - b.time)
}

/** Shown, word for word, whatever stopped Reflector's records being read. */
export const REFLECTOR_FAILED = 'Reflector’s prices could not be read from Stellar testnet.'

let reflectorRecords: ReflectorRecords | null = null
/** Reflector's records on testnet, read once for every screen that shows them. */
function reflector(): ReflectorRecords {
  if (!reflectorRecords) reflectorRecords = new ReflectorRecords(rpcEntries(NETWORKS.testnet.rpcUrl))
  return reflectorRecords
}

async function readReflector(): Promise<ReflectorRecords> {
  const records = reflector()
  try {
    await records.read()
  } catch {
    throw new Error(REFLECTOR_FAILED)
  }
  return records
}

/** A market's recent prices, oldest first, from wherever its chart's are. */
export async function readPrices(market: PerpsMarketInfo, intervalMs: number): Promise<PricePoint[]> {
  const { chart } = market
  if (chart.source === 'reflector') return (await readReflector()).points(chart.asset, intervalMs).slice(-MAX_CANDLES)
  const response = await fetch(candlesUrl(intervalMs))
  if (!response.ok) throw new Error(`Prices from ${chart.venue} could not be read just now.`)
  return parseCandles(await response.json())
}

/** A market's change over the last day, in percent: null when it is not known. */
export async function readDayChange(market: PerpsMarketInfo): Promise<number | null> {
  const { chart } = market
  if (chart.source === 'reflector') return (await readReflector()).dayChange(chart.asset)
  return change24h(await readPrices(market, HOUR_MS))
}

/**
 * An asset's change over the last day, in percent: the latest period's average
 * price against that of the last period that started a day or more ago. Null
 * when the periods do not reach back a day.
 */
export function change24h(points: PricePoint[], now = Date.now()): number | null {
  if (points.length < 2) return null
  const last = points[points.length - 1]
  let base: PricePoint | undefined
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].time <= now - DAY_MS) {
      base = points[i]
      break
    }
  }
  if (!base || base.average <= 0) return null
  return ((last.average - base.average) / base.average) * 100
}

// ---- The market's recent trades, from its events ----

export type TradeKind = 'opened' | 'closed' | 'liquidated'

export interface MarketTrade {
  kind: TradeKind
  /** The position's id. */
  id: bigint
  owner: string
  /** Long or short, and the size: from the opening, when it is in the stretch read. */
  long: boolean | null
  size: bigint | null
  /** The guard's price the trade used, with 14 decimals. */
  price: bigint
  /** Closed: the price gain or loss, before fees. */
  pnl: bigint | null
  /** Closed: what the owner was paid. Liquidated: the liquidator's reward. */
  amount: bigint | null
  ledger: number
  /** When the ledger closed, ISO 8601. */
  at: string
  txHash: string
}

/** The parts of an RPC event this reads. */
export interface RawMarketEvent {
  topic: xdr.ScVal[]
  value: xdr.ScVal
  ledger: number
  ledgerClosedAt: string
  txHash: string
}

const TRADE_KINDS: readonly string[] = ['opened', 'closed', 'liquidated']

/**
 * One of the market's events as a trade, or null for an event that is not
 * one (the pool being funded). Each event's first topic is its name and the
 * second its owner; the rest is a map (contracts-defi/perps/src/lib.rs).
 */
export function parseTradeEvent(event: RawMarketEvent): MarketTrade | null {
  const name = event.topic[0] ? scValToNative(event.topic[0]) : null
  if (typeof name !== 'string' || !TRADE_KINDS.includes(name)) return null
  const owner = event.topic[1] ? scValToNative(event.topic[1]) : null
  const data = scValToNative(event.value) as Record<string, unknown> | null
  if (typeof owner !== 'string' || !data || typeof data !== 'object') {
    throw new Error('The perps market reported a trade in an unexpected shape.')
  }
  const big = (v: unknown): bigint | null => (typeof v === 'bigint' ? v : null)
  const id = big(data.id)
  const price = big(data.price)
  if (id === null || price === null) throw new Error('The perps market reported a trade in an unexpected shape.')
  const kind = name as TradeKind
  return {
    kind,
    id,
    owner,
    long: kind === 'opened' && typeof data.long === 'boolean' ? data.long : null,
    size: kind === 'opened' ? big(data.size) : null,
    price,
    pnl: kind === 'closed' ? big(data.pnl) : null,
    amount: kind === 'closed' ? big(data.payout) : kind === 'liquidated' ? big(data.reward) : null,
    ledger: event.ledger,
    at: event.ledgerClosedAt,
    txHash: event.txHash,
  }
}

/**
 * Trades newest first, each closing or liquidation given its position's side
 * and size from its opening, when that opening is among them.
 */
export function joinTrades(trades: MarketTrade[]): MarketTrade[] {
  const openings = new Map<bigint, MarketTrade>()
  for (const t of trades) if (t.kind === 'opened') openings.set(t.id, t)
  return trades
    .map((t) => {
      const opening = t.kind === 'opened' ? null : openings.get(t.id)
      return opening ? { ...t, long: opening.long, size: opening.size } : t
    })
    .sort((a, b) => b.ledger - a.ledger)
}

/** About a day of ledgers, at five to six seconds each. */
const TRADES_WINDOW = 17_280
const EVENTS_PAGE = 200
/** A cap on requests per read: a day of this testnet market takes two or three. */
const MAX_PAGES = 8

/**
 * The ledger an events cursor stands at. A cursor is a TOID, whose top 32
 * bits are the ledger, then a dash and an event index.
 */
export function cursorLedger(cursor: string): number | null {
  const toid = cursor.split('-')[0]
  if (!/^\d+$/.test(toid)) return null
  return Number(BigInt(toid) >> 32n)
}

/**
 * A market's trades over about the last day, newest first. Refused, as
 * everything read of a market is, when its contract is not the market listed
 * (lib/perps.ts readMarket).
 */
export function readTrades(net: { rpcUrl: string; networkPassphrase: string }, listing: Listing): Promise<MarketTrade[]> {
  return ifListed(net, listing, readEvents(net, listing.contract))
}

async function readEvents(net: { rpcUrl: string }, market: string): Promise<MarketTrade[]> {
  const server = new SorobanRpc.Server(net.rpcUrl)
  const health = await server.getHealth()
  // The RPC keeps events for a limited stretch; ask for no more than it has.
  const startLedger = Math.max(health.oldestLedger, health.latestLedger - TRADES_WINDOW)
  const filters: SorobanRpc.Api.EventFilter[] = [{ type: 'contract', contractIds: [market] }]
  const events: RawMarketEvent[] = []
  let page = await server.getEvents({ startLedger, filters, limit: EVENTS_PAGE })
  // Each request searches a stretch of ledgers, not all of them: an empty page
  // with a cursor short of the latest ledger means "go on from here", not "none".
  for (let pages = 1; ; pages++) {
    events.push(...page.events)
    const reached = cursorLedger(page.cursor)
    const done = page.events.length < EVENTS_PAGE && (reached === null || reached >= page.latestLedger)
    if (done || pages >= MAX_PAGES) break
    page = await server.getEvents({ cursor: page.cursor, filters, limit: EVENTS_PAGE })
  }
  return joinTrades(events.map(parseTradeEvent).filter((t): t is MarketTrade => t !== null))
}
