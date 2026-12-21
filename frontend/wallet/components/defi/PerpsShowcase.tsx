'use client'

/**
 * Perps, shown by its own numbers: the live price and its last day on a gold
 * block, a ticket to try, and what the oracles say. They are on the DeFi page
 * (app/defi/page.tsx) and on Perps' own (app/defi/[feature]/page.tsx).
 *
 * Everything shown is read, nothing is made up: the line and the day's change
 * from where each chart's prices are (lib/perpsMarketData.ts) and the rest
 * from the testnet markets and price guard, whichever network the wallet is
 * on, since the markets are on testnet only. Each part is shown when its own
 * answer comes, and one that got none is a dash rather than a placeholder that
 * never ends: so is a market whose contract is not the one Veil lists
 * (lib/perps.ts readMarket). A page opened later starts from what the last one
 * read.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

import { leverageChoices, type Side } from '@/components/perps/OrderTicket'
import { AssetMark } from '@/components/perps/AssetMark'
import { bpsPercent, change24hText, dollars, usd } from '@/components/perps/ui'
import { Pending } from '@/components/ui/primitives'
import { isPending, useReads, type Read } from '@/hooks/useReads'
import { NETWORKS } from '@/lib/network'
import { percentFrom, previewOpen, readMarket, type PerpsMarket } from '@/lib/perps'
import { chartWords, readDayChange, readPrices, type PricePoint } from '@/lib/perpsMarketData'
import { DEFAULT_MARKET, PERPS_MARKETS, pairOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'
import { readGuardInspection, type GuardInspection } from '@/lib/priceGuard'
import { timeLabel } from '@/lib/timeLabel'
import { within } from '@/lib/timeLimit'

const REFRESH_MS = 60_000
/** After this a read has failed, and what it was for shows a dash or its last value. */
const ANSWER_LIMIT_MS = 20_000
/** A price read longer ago than this says when it was. */
const OLD_MS = 3 * 60_000
const PERIOD_MS = 15 * 60_000
/** A day of 15-minute periods. */
const LINE_POINTS = 96
/** What the ticket to try puts in: 2 USDC. */
const EXAMPLE_MARGIN = 20_000_000n

type Reads<T> = Record<string, Read<T>>
interface Live {
  /** By market, as are the prices and the day's change. */
  markets: Reads<PerpsMarket>
  prices: Reads<PricePoint[]>
  changes: Reads<number | null>
  /** The oracles' readings, by market. Only the first one's are read. */
  guards: Reads<GuardInspection>
}

const EMPTY: Live = { markets: {}, prices: {}, changes: {}, guards: {} }
const LiveContext = createContext<Live>(EMPTY)

// What was read last. Only the browser's effects below write it, so the first
// page of a visit still renders the same on the server and the client.
let lastRead: Live = EMPTY

/** A read that gives up: no answer in time is a failure like any other. */
const inTime = async <T,>(work: Promise<T>): Promise<T> => {
  const answer = await within(work, ANSWER_LIMIT_MS)
  if (answer === null) throw new Error('No answer in time.')
  return answer
}

export function PerpsLiveProvider({ children }: { children: ReactNode }) {
  const [markets, loadMarket] = useReads<PerpsMarket>(lastRead.markets)
  const [prices, loadPrices] = useReads<PricePoint[]>(lastRead.prices)
  const [changes, loadChange] = useReads<number | null>(lastRead.changes)
  const [guards, loadGuard] = useReads<GuardInspection>(lastRead.guards)

  useEffect(() => {
    const load = () => {
      for (const info of PERPS_MARKETS) {
        void loadMarket(info.slug, inTime(readMarket(NETWORKS.testnet, info)))
        void loadPrices(info.slug, inTime(readPrices(info, PERIOD_MS)))
        void loadChange(info.slug, inTime(readDayChange(info)))
      }
      void loadGuard(DEFAULT_MARKET.slug, inTime(readGuardInspection(DEFAULT_MARKET, NETWORKS.testnet)))
    }
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => clearInterval(timer)
  }, [loadMarket, loadPrices, loadChange, loadGuard])

  useEffect(() => {
    lastRead = { markets, prices, changes, guards }
  }, [markets, prices, changes, guards])

  return <LiveContext.Provider value={{ markets, prices, changes, guards }}>{children}</LiveContext.Provider>
}

const useLive = () => useContext(LiveContext)

/** A figure from a read: the value, a placeholder while it is read for the first time, or a dash when it could not be. */
function shown<T>(read: Read<T> | undefined, show: (value: T) => ReactNode): ReactNode {
  if (read?.value !== undefined) return show(read.value)
  return isPending(read) ? <Pending /> : '—'
}

/** What a market trades at. No agreed price means nothing can trade, which is not the same as not knowing. */
const priceText = (info: PerpsMarketInfo) => (market: PerpsMarket) =>
  market.price === null ? 'Paused' : usd(market.price, info.digits)

/** "at 14:02" once a reading is too old to be called now. */
const readAt = (read: Read<unknown> | undefined) =>
  read?.at !== undefined && Date.now() - read.at > OLD_MS ? timeLabel(read.at) : null

/** A market's last day, drawn once from left to right, to the edges of its box. */
function PriceLine({ points }: { points: PricePoint[] | undefined }) {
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

  const values = points?.slice(-LINE_POINTS).map((p) => p.average) ?? []
  const ready = values.length > 1 && size.w > 0 && size.h > 0
  let line = ''
  let end = { x: 0, y: 0 }
  if (ready) {
    const lo = Math.min(...values)
    const span = Math.max(...values) - lo || lo * 0.01
    // It ends short of the edge, so the last point shows whole.
    const right = size.w - 40
    const points = values.map((v, i) => ({
      x: (right * i) / (values.length - 1),
      y: 12 + (1 - (v - lo) / span) * (size.h - 40),
    }))
    line = points.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('')
    end = points[points.length - 1]
  }

  return (
    <div ref={box} className="veil-market__line" aria-hidden="true">
      {ready && (
        <svg width={size.w} height={size.h}>
          <path d={line} pathLength={1} />
          <circle cx={end.x} cy={end.y} r={7} />
        </svg>
      )}
    </div>
  )
}

/** The gold block: a market's price now, large, over its last day. */
export function PerpsPanel({
  title,
  text,
  sayLine = false,
  children,
}: {
  title: string
  text: string
  /** Ends the text by saying what the line is, for the market shown. */
  sayLine?: boolean
  children?: ReactNode
}) {
  const { markets, prices, changes } = useLive()
  const [info, setInfo] = useState(DEFAULT_MARKET)
  const market = markets[info.slug]
  const line = prices[info.slug]
  const change = changes[info.slug]?.value ?? null
  const old = readAt(market)

  return (
    <section className="veil-panel on-gold veil-market" aria-label={title}>
      <div className="veil-market__top">
        <div className="veil-market__words">
          <h2 className="veil-h2">{title}</h2>
          <p className="veil-text">
            {text}
            {sayLine && ` The line is ${chartWords(info).line}.`}
          </p>
          {children}
        </div>
        <div className="veil-market__now">
          {PERPS_MARKETS.length > 1 && (
            <div role="radiogroup" aria-label="Market" className="veil-seg">
              {PERPS_MARKETS.map((m) => (
                <button key={m.slug} type="button" role="radio" aria-checked={info === m} onClick={() => setInfo(m)}>
                  {m.code}
                </button>
              ))}
            </div>
          )}
          <p className="veil-market__pair">
            <AssetMark code={info.code} size={28} />
            {pairOf(info)}
          </p>
          <p className="veil-market__price">{shown(market, priceText(info))}</p>
          <p className="veil-market__notes">
            {change !== null && <span>{change24hText(change)} in 24 hours</span>}
            <span>{shown(market, ({ pool }) => `${dollars(pool)} in the pool`)}</span>
            {old && <span>Read at {old}</span>}
          </p>
        </div>
      </div>
      <PriceLine points={line?.value} />
    </section>
  )
}

/**
 * A trade to try: 2 USDC, at the guard's price. Beside the ticket stands the
 * number that leverage changes most, how far the price may move before the
 * trade is closed. It opens nothing.
 */
export function PerpsTryout() {
  const { markets } = useLive()
  const [info, setInfo] = useState(DEFAULT_MARKET)
  const [side, setSide] = useState<Side>('long')
  const [leverage, setLeverage] = useState<number>(5)
  const read = markets[info.slug]
  const market = read?.value
  const price = market?.price ?? null
  // As much leverage as this market allows: its contract's own config once read, its listing until then.
  const choices = leverageChoices(market?.config.maxLeverage ?? info.maxLeverage)
  // A choice this market does not offer is tried at the largest it offers below that.
  const tried = choices.filter((l) => l <= leverage).pop() ?? choices[0]
  const preview =
    market && price !== null ? previewOpen(market.config, EXAMPLE_MARGIN, tried, side === 'long', price) : null
  const move = preview && price !== null ? percentFrom(price, preview.liquidationPrice) : null
  const old = readAt(read)
  // Read, but with no price to work from: that is a dash, not a placeholder.
  const none = isPending(read) ? <Pending /> : '—'

  const rows: [string, ReactNode][] = [
    ['Margin', dollars(EXAMPLE_MARGIN)],
    ['Position size', preview ? dollars(preview.size) : none],
    ['Entry price', price === null ? none : usd(price, info.digits)],
    [
      'Liquidation price',
      preview && move !== null
        ? `${usd(preview.liquidationPrice, info.digits)} (${move > 0 ? '+' : ''}${move.toFixed(1)}%)`
        : none,
    ],
    ['Opening fee', preview ? dollars(preview.openFee) : none],
  ]

  return (
    <section className="veil-panel on-sand veil-tryout" aria-labelledby="perps-try">
      <div className="veil-tryout__words">
        <h2 id="perps-try" className="veil-h2">Try one before you open it</h2>
        <p className="veil-text">
          Pick a side and how much leverage. More leverage makes more of each move, and leaves the price less room before
          the trade is closed and most of your margin is gone.
        </p>
        <div className="veil-tryout__room" aria-live="polite">
          <p className="veil-market__price">{move === null ? none : `${Math.abs(move).toFixed(1)}%`}</p>
          <p className="veil-h3">
            {side === 'long' ? 'is how far the price can fall' : 'is how far the price can rise'}
          </p>
        </div>
      </div>
      <div className="veil-try on-ink">
        <p className="veil-h3">
          A {tried}x {side} on {info.code} with 2 USDC{old ? `, at the price from ${old}` : ', at the price now'}
        </p>
        {PERPS_MARKETS.length > 1 && (
          <div role="radiogroup" aria-label="Market" className="veil-seg veil-seg--wide">
            {PERPS_MARKETS.map((m) => (
              <button key={m.slug} type="button" role="radio" aria-checked={info === m} onClick={() => setInfo(m)}>
                {m.code}
              </button>
            ))}
          </div>
        )}
        <div role="radiogroup" aria-label="Long or short" className="veil-seg veil-seg--wide">
          {(['long', 'short'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => setSide(s)}>
              {s === 'long' ? 'Long' : 'Short'}
            </button>
          ))}
        </div>
        <div role="radiogroup" aria-label="Leverage" className="veil-seg veil-seg--wide">
          {choices.map((x) => (
            <button key={x} type="button" role="radio" aria-checked={tried === x} onClick={() => setLeverage(x)}>
              {x}x
            </button>
          ))}
        </div>
        <dl className="veil-rows">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className={label === 'Liquidation price' ? 'text-down' : undefined}>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

/**
 * What each oracle says now for the first market, and the middle one, which is
 * what its trades use. Where there are other markets it says whose they are.
 */
export function PerpsReadings() {
  const { guards } = useLive()
  const { slug, sources, digits } = DEFAULT_MARKET
  const guard = guards[slug]
  const readings = guard?.value?.readings
  return (
    <dl className="veil-rows">
      {sources.map((source) => {
        const reading = readings?.find((r) => r.source === source)
        return (
          <div key={source}>
            <dt>{source}</dt>
            <dd>{shown(guard, () => (reading?.price != null ? usd(reading.price, digits) : reading?.state ?? '—'))}</dd>
          </div>
        )
      })}
      <div>
        <dt>{PERPS_MARKETS.length > 1 ? `Used for ${pairOf(DEFAULT_MARKET)} trades` : 'Used for trades'}</dt>
        <dd>{shown(guard, ({ price }) => (price === null ? 'None' : usd(price, digits)))}</dd>
      </div>
    </dl>
  )
}

/** What a trade costs, from the market's own settings. */
export function PerpsFees() {
  const market = useLive().markets[DEFAULT_MARKET.slug]
  // Each market has its own settings: say whose these are once there are several.
  const of = PERPS_MARKETS.length > 1 ? ` on ${pairOf(DEFAULT_MARKET)}` : ''
  return (
    <dl className="veil-rows">
      <div>
        <dt>{`Opening${of}`}</dt>
        <dd>{shown(market, ({ config }) => `${bpsPercent(config.feeBps)} of the size`)}</dd>
      </div>
      <div>
        <dt>{`Closing${of}`}</dt>
        <dd>{shown(market, ({ config }) => `${bpsPercent(config.feeBps)} of the size`)}</dd>
      </div>
      <div>
        <dt>{`Holding${of}`}</dt>
        <dd>{shown(market, ({ config }) => `${bpsPercent(config.holdBpsPerDay)} a day`)}</dd>
      </div>
    </dl>
  )
}
