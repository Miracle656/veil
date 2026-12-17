'use client'

/**
 * The live parts of the Perps page (app/defi/[feature]/page.tsx): XLM's price
 * line behind the hero, each market's price, a ticket to try a market, a side
 * and a leverage on at today's price, and how a trade works with the oracles'
 * own readings. The Perps card on /defi shows the line and the price too.
 *
 * Everything shown is read, nothing is made up: the line and the day's changes
 * from where each chart's prices are (lib/perpsMarketData.ts) and the rest
 * from the testnet markets and price guard, whichever network the wallet is
 * on, since the markets are on testnet only. One provider reads it all for the
 * page, and a page opened later starts from what the last one read.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownRight, ArrowUpRight, KeyRound } from 'lucide-react'

import { LEVERAGES, type Side } from '@/components/perps/OrderTicket'
import { bpsPercent, change24hText, dollars, listed, signTone, usd } from '@/components/perps/ui'
import { Pending } from '@/components/ui/primitives'
import { NETWORKS } from '@/lib/network'
import { percentFrom, previewOpen, readMarket, type PerpsMarket } from '@/lib/perps'
import { change24h, readCandles, type Candle } from '@/lib/perpsMarketData'
import { DEFAULT_MARKET, PERPS_MARKETS, pairOf } from '@/lib/perpsMarkets'
import { readGuardInspection, type GuardInspection } from '@/lib/priceGuard'

const REFRESH_MS = 60_000
const PERIOD_MS = 15 * 60_000
/** A day of 15-minute periods. */
const LINE_POINTS = 96
/** What the ticket to try puts in: 2 USDC. */
const EXAMPLE_MARGIN = 20_000_000n

type MarketLive = { market: PerpsMarket | null; candles: Candle[] | null; change: number | null }
/** Each market by its slug, and the oracles' readings of the first one's asset. */
type Live = { markets: Record<string, MarketLive>; inspection: GuardInspection | null }

const UNREAD: MarketLive = { market: null, candles: null, change: null }
const EMPTY: Live = { markets: {}, inspection: null }
const LiveContext = createContext<Live>(EMPTY)

// What was read last. Only the browser's effect below writes it, so the first
// page of a visit still renders the same on the server and the client.
let lastRead: Live = EMPTY

export function PerpsLiveProvider({ children }: { children: ReactNode }) {
  const [live, setLive] = useState<Live>(() => lastRead)

  useEffect(() => {
    let stopped = false
    const load = async () => {
      // A read that fails keeps what the last one found.
      const orLast = <T,>(reading: Promise<T>, last: T | null) => reading.catch(() => last)
      const [inspection, markets] = await Promise.all([
        orLast(readGuardInspection(DEFAULT_MARKET, NETWORKS.testnet), lastRead.inspection),
        Promise.all(
          PERPS_MARKETS.map(async (info) => {
            const last = lastRead.markets[info.slug] ?? UNREAD
            const [market, candles] = await Promise.all([
              orLast(readMarket(NETWORKS.testnet, info.contract), last.market),
              orLast(readCandles(info, PERIOD_MS), last.candles),
            ])
            return [info.slug, { market, candles, change: candles && change24h(candles) }] as const
          }),
        ),
      ])
      if (stopped) return
      lastRead = { markets: Object.fromEntries(markets), inspection }
      setLive(lastRead)
    }
    void load()
    const timer = setInterval(() => void load(), REFRESH_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>
}

const useLive = () => useContext(LiveContext)
/** One market of them: the first, unless another is named. */
const useMarket = (slug: string = DEFAULT_MARKET.slug) => useLive().markets[slug] ?? UNREAD

/**
 * XLM's last day on Stellar's exchange, drawn to fill its box. `id` names its
 * gradient. `clear` is how much of the box's foot, in pixels, the line keeps
 * above, for what is written there; a quarter of it if nothing is said.
 */
function PriceLine({ id, className, clear }: { id: string; className: string; clear?: number }) {
  const { candles, change } = useMarket()
  // The line takes the day's direction, as the 24h change beside it does.
  const tone = change !== null && change < 0 ? '#E5484D' : '#00A7B5'
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  useEffect(() => {
    const el = box.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) =>
      setSize({ w: Math.floor(entry.contentRect.width), h: Math.floor(entry.contentRect.height) }),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const points = candles?.slice(-LINE_POINTS) ?? []
  const ready = points.length > 1 && size.w > 0 && size.h > 0
  let line = ''
  let area = ''
  let end = { x: 0, y: 0 }
  if (ready) {
    const values = points.map((c) => c.average)
    const lo = Math.min(...values)
    const hi = Math.max(...values)
    const span = hi - lo || hi * 0.01
    // The line ends short of the edge, so its last point shows whole, and on
    // a wide screen past the ticket in front of it.
    const right = size.w - 24
    const top = size.h * 0.12
    const room = size.h - top - (clear ?? size.h * 0.26)
    const x = (i: number) => (right * i) / (points.length - 1)
    const y = (v: number) => top + (1 - (v - lo) / span) * room
    line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
    area = `${line}L${right.toFixed(1)},${size.h}L0,${size.h}Z`
    end = { x: right, y: y(values[values.length - 1]) }
  }

  return (
    <div ref={box} className={`veil-price-line ${className}`} aria-hidden="true">
      {ready && (
        <>
          <svg width={size.w} height={size.h} className="absolute inset-0">
            <defs>
              <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={tone} stopOpacity={0.2} />
                <stop offset="100%" stopColor={tone} stopOpacity={0} />
              </linearGradient>
            </defs>
            <path d={area} fill={`url(#${id})`} className="veil-price-line__area" />
            <path
              d={line}
              pathLength={1}
              fill="none"
              stroke={tone}
              strokeWidth={2}
              strokeLinejoin="round"
              className="veil-price-line__stroke"
            />
          </svg>
          <span className="veil-price-line__dot" style={{ left: end.x, top: end.y, color: tone }} />
        </>
      )}
    </div>
  )
}

/** The line across the bottom of the Perps page's hero. */
export function PerpsHeroLine() {
  return <PriceLine id="perps-hero-fill" className="veil-feature-hero__line" />
}

/** The picture on the Perps card: the line, with the price and the day's change under it. */
export function PerpsCardLive() {
  const { market, change } = useMarket()
  const price = market?.price ?? null
  return (
    <>
      <PriceLine id="perps-card-fill" className="veil-defi-card__line" clear={186} />
      <div className="veil-defi-card__price">
        <span>{DEFAULT_MARKET.code}</span>
        <strong>{price === null ? <Pending /> : usd(price, DEFAULT_MARKET.digits)}</strong>
        {change === null ? null : <em className={signTone(change)}>{change24hText(change)} in 24 hours</em>}
      </div>
    </>
  )
}

/** Every market's price and its day's change, live, and what their pools hold between them. */
export function PerpsHeroStats() {
  const { markets } = useLive()
  const pools = PERPS_MARKETS.map((m) => markets[m.slug]?.market?.pool)
  // One pool that is not read yet leaves the total unknown.
  const total = pools.reduce((sum, pool) => (sum === undefined || pool === undefined ? undefined : sum + pool), 0n)

  return (
    <dl className="veil-feature-stats veil-enter" style={{ ['--d' as string]: 3 }}>
      {PERPS_MARKETS.map((info) => {
        const { market, change } = markets[info.slug] ?? UNREAD
        return (
          <div key={info.slug} className="veil-feature-stats__item">
            <dt>
              {pairOf(info)}
              {change !== null && <span className={`ml-2 ${signTone(change)}`}>{change24hText(change)}</span>}
            </dt>
            <dd className="text-gold">{!market ? <Pending /> : market.price === null ? 'Paused' : usd(market.price, info.digits)}</dd>
          </div>
        )
      })}
      <div className="veil-feature-stats__item">
        <dt>In the pools</dt>
        <dd>{total === undefined ? <Pending /> : dollars(total)}</dd>
      </div>
    </dl>
  )
}

/** The trading screen's ticket to try: 2 USDC, at the guard's price now. It opens nothing. */
export function PerpsTicketPreview() {
  const [info, setInfo] = useState(DEFAULT_MARKET)
  const { market } = useMarket(info.slug)
  const [side, setSide] = useState<Side>('long')
  const [leverage, setLeverage] = useState<number>(5)
  const price = market?.price ?? null
  const preview =
    market && price !== null ? previewOpen(market.config, EXAMPLE_MARGIN, leverage, side === 'long', price) : null
  const move = preview && price !== null ? percentFrom(price, preview.liquidationPrice) : null

  const rows: [string, string | null, string?][] = [
    ['Margin', dollars(EXAMPLE_MARGIN)],
    ['Position size', preview && dollars(preview.size)],
    ['Entry price', price === null ? null : usd(price, info.digits)],
    [
      'Liquidation price',
      preview && usd(preview.liquidationPrice, info.digits),
      move === null ? undefined : `${move > 0 ? '+' : ''}${move.toFixed(1)}%`,
    ],
    ['Opening fee', preview && dollars(preview.openFee)],
  ]

  return (
    <div className="veil-feature-ticket">
      <h2 className="veil-feature-ticket__title" aria-live="polite">
        A {leverage}x {side} on {info.code} with 2 USDC, priced now
      </h2>
      <div role="radiogroup" aria-label="Market" className="veil-feature-ticket__levers">
        {PERPS_MARKETS.map((m) => (
          <button key={m.slug} type="button" role="radio" aria-checked={info === m} onClick={() => setInfo(m)}>
            {m.code}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Long or short" className="veil-feature-ticket__sides">
        {(['long', 'short'] as const).map((s) => (
          <button key={s} type="button" role="radio" aria-checked={side === s} data-side={s} onClick={() => setSide(s)}>
            {s === 'long' ? 'Long' : 'Short'}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Leverage" className="veil-feature-ticket__levers">
        {LEVERAGES.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={leverage === x} onClick={() => setLeverage(x)}>
            {x}x
          </button>
        ))}
      </div>
      <dl className="veil-feature-ticket__rows">
        {rows.map(([label, value, note]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={label === 'Liquidation price' ? 'text-[#FF8A80]' : undefined}>
              {value ?? <Pending />}
              {note && <span className="text-white/40"> ({note})</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** Three cards: sides and leverage, the oracles' readings, the fees and the passkey. */
export function PerpsHowItWorks() {
  const { inspection } = useLive()
  const config = useMarket().market?.config
  const { code, digits, sources } = DEFAULT_MARKET
  const readings = inspection
    ? inspection.readings.map((r) => ({
        source: r.source,
        fresh: r.state === 'Fresh',
        shown: r.price !== null ? usd(r.price, digits) : r.state,
      }))
    : sources.map((source) => ({ source, fresh: false, shown: null }))
  const fees: [string, string | null][] = [
    ['Opening', config ? `${bpsPercent(config.feeBps)} of the size` : null],
    ['Closing', config ? `${bpsPercent(config.feeBps)} of the size` : null],
    ['Holding', config ? `${bpsPercent(config.holdBpsPerDay)} a day` : null],
  ]

  return (
    <section aria-labelledby="perps-how" className="veil-feature-how">
      <h2 id="perps-how" className="veil-feature-how__title">
        How a trade works
      </h2>
      <div className="veil-feature-how__grid">
        <article className="veil-feature-card">
          <div className="veil-feature-card__visual" aria-hidden="true">
            <div className="veil-feature-sides">
              <span className="is-long">
                <ArrowUpRight size={16} strokeWidth={2} /> Long
              </span>
              <span className="is-short">
                <ArrowDownRight size={16} strokeWidth={2} /> Short
              </span>
            </div>
            <div className="veil-feature-levers">
              {LEVERAGES.map((x) => (
                <span key={x} style={{ ['--x' as string]: x }}>
                  {x}x
                </span>
              ))}
            </div>
          </div>
          <h3>Long or short, 1x to 10x</h3>
          <p>
            A long gains when the price rises, a short when it falls. Leverage multiplies the gain and the loss, and
            sets how far the price can move against you.
          </p>
        </article>

        <article className="veil-feature-card">
          <div className="veil-feature-card__visual" aria-hidden="true">
            <ul className="veil-feature-oracles">
              {readings.map((r) => (
                <li key={r.source}>
                  <span className={`veil-feature-oracles__dot${r.fresh ? ' is-fresh' : ''}`} />
                  <span className="veil-feature-oracles__name">{r.source}</span>
                  <span className="veil-feature-oracles__price">{r.shown ?? <Pending />}</span>
                </li>
              ))}
            </ul>
            <div className="veil-feature-oracles__median">
              {code} median{' '}
              <strong>{inspection ? (inspection.price === null ? 'None' : usd(inspection.price, digits)) : <Pending />}</strong>
            </div>
          </div>
          <h3>One price from three oracles</h3>
          <p>
            Opening, closing and liquidation all use the middle of {listed(sources)}. Nothing trades unless at least two
            are fresh and agree within 1.5%.
          </p>
        </article>

        <article className="veil-feature-card">
          <div className="veil-feature-card__visual" aria-hidden="true">
            <dl className="veil-feature-fees">
              {fees.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v ?? <Pending />}</dd>
                </div>
              ))}
            </dl>
            <div className="veil-feature-passkey">
              <KeyRound size={14} strokeWidth={2} /> Confirmed with your passkey
            </div>
          </div>
          <h3>Your passkey signs each trade</h3>
          <p>
            No seed phrase and no exchange account. Margin comes from your spending account, and closing pays it back
            there, with the gain or less the loss.
          </p>
        </article>
      </div>
    </section>
  )
}
