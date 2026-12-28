'use client'

/**
 * Below the chart: the trader's open positions in every market, then the
 * chosen market's recent trades and its rules, as tabs.
 */
import { explorer, shortAddress } from '@/components/defi/screen'
import { PendingRows } from '@/components/ui/primitives'
import { formatUsdc, leverageOf, wholeCents, type PerpsHolding, type PerpsMarket } from '@/lib/perps'
import type { MarketTrade } from '@/lib/perpsMarketData'
import { pairOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'

import { DOWN_TEXT, SideBadge, bpsPercent, dollars, listed, signTone, signedDollars, usd } from './ui'

export type PositionsTab = 'positions' | 'trades' | 'info'

/** An open position, with the market it is in: what it is called, and what was last read of it. */
export interface HeldPosition extends PerpsHolding {
  info: PerpsMarketInfo
  market: PerpsMarket | null
}

/** What is running while a position is being closed. Each market numbers its own positions. */
export const closingKey = (info: PerpsMarketInfo, id: bigint) => `close-${info.slug}-${id}`

/** A trade's time; its date too when it was not today. */
function tradeTime(iso: string): string {
  const at = new Date(iso)
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  if (at.toDateString() === new Date().toDateString()) return time
  return `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`
}

/** A gain or loss as a share of what is in the position: "+2.4%". */
function roe(pnl: bigint, collateral: bigint): string {
  if (collateral <= 0n) return ''
  const percent = Number((pnl * 10_000n) / collateral) / 100
  return `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`
}

export function PositionsPanel({
  info,
  tab,
  onTab,
  positions,
  positionsPending,
  positionsUnread,
  market,
  busy,
  onClose,
  onMarket,
  trades,
  tradesFailed,
  owner,
  area,
}: {
  /** The chosen market, whose trades and rules these are. */
  info: PerpsMarketInfo
  tab: PositionsTab
  onTab: (tab: PositionsTab) => void
  /** The trader's positions, oldest first, each market's from its last good read. */
  positions: HeldPosition[]
  /** Some market's positions are being read for the first time. */
  positionsPending: boolean
  /** The markets whose latest positions read failed. What they held at their last good read is still in `positions`. */
  positionsUnread: readonly PerpsMarketInfo[]
  market: PerpsMarket | null
  busy: string | null
  onClose: (position: HeldPosition) => void
  /** Shows another market. */
  onMarket: (info: PerpsMarketInfo) => void
  trades: MarketTrade[] | null
  tradesFailed: boolean
  owner: string | null
  /** Where the page's grid puts it. */
  area?: string
}) {
  const tabs: { key: PositionsTab; label: string }[] = [
    { key: 'positions', label: positions.length > 0 ? `Positions (${positions.length})` : 'Positions' },
    { key: 'trades', label: `${info.code} trades` },
    { key: 'info', label: `${info.code} rules` },
  ]

  return (
    <section aria-label="Positions and trades" data-area={area} data-tour="perps-positions">
      <div role="tablist" aria-label="Positions and trades" className="veil-tabs">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => onTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel">
        {tab === 'positions' && (
          <Positions
            positions={positions}
            pending={positionsPending}
            unread={positionsUnread}
            busy={busy}
            onClose={onClose}
            onMarket={onMarket}
          />
        )}
        {tab === 'trades' && <Trades info={info} trades={trades} failed={tradesFailed} owner={owner} />}
        {tab === 'info' && market && <Rules info={info} market={market} />}
      </div>
    </section>
  )
}

/** A list being read for the first time. */
function Reading({ rows }: { rows: number }) {
  return <PendingRows count={rows} className="" />
}

/** The pair a position is in, which shows that market, and the position's number there. */
function Pair({ position: { info, position }, onMarket }: { position: HeldPosition; onMarket: (info: PerpsMarketInfo) => void }) {
  return (
    <span>
      <button type="button" aria-label={`Show the ${pairOf(info)} market`} onClick={() => onMarket(info)} className="font-semibold hover:underline">
        {pairOf(info)}
      </button>{' '}
      <span className="text-muted">#{position.id.toString()}</span>
    </span>
  )
}

function Positions({
  positions,
  pending,
  unread,
  busy,
  onClose,
  onMarket,
}: {
  positions: HeldPosition[]
  pending: boolean
  unread: readonly PerpsMarketInfo[]
  busy: string | null
  onClose: (position: HeldPosition) => void
  onMarket: (info: PerpsMarketInfo) => void
}) {
  // A market read well before keeps its positions on the list, from that read.
  const kept = unread.filter((m) => positions.some((p) => p.info === m))
  const missing = unread.length > 0 && (
    <p className="veil-small py-4">
      Your {listed(unread.map(({ code }) => code))} positions could not be read.
      {kept.length > 0 && ` Those listed for ${listed(kept.map(({ code }) => code))} are from the last read.`}
    </p>
  )
  if (positions.length === 0) {
    // There are none only once every market has answered with none.
    if (pending || missing) {
      return (
        <>
          {pending && <Reading rows={2} />}
          {missing}
        </>
      )
    }
    return <p className="veil-text py-7">No open positions. Open one with the ticket.</p>
  }

  const due = positions.filter((p) => p.quote?.liquidatable).map((p) => `${pairOf(p.info)} #${p.position.id}`)

  return (
    <>
      {/* A row of two lines for each position (app/styles/perps.css). Where
          the panel is wide, the figures' names stand once, above them. */}
      <div className="veil-positions">
        <div className="veil-positions__head" aria-hidden="true">
          <span>Market</span>
          <span>Size</span>
          <span>Entry</span>
          <span>Liq. price</span>
          <span>PnL (ROE)</span>
          <span />
          <span>Margin</span>
          <span>Mark</span>
          <span>Close pays</span>
          <span />
        </div>
        <ul>
          {positions.map((p) => (
            <Position key={`${p.info.slug}-${p.position.id}`} held={p} busy={busy} onClose={onClose} onMarket={onMarket} />
          ))}
        </ul>
      </div>
      {/* Another market's positions are still to come. */}
      {pending && <Reading rows={1} />}

      {due.length > 0 && (
        <p className="veil-error py-4" role="alert">
          {due.length === 1 ? `${due[0]} has reached its` : `${listed(due)} have reached their`} liquidation price: anyone can now
          close {due.length === 1 ? 'it' : 'them'} for a small reward, and most of what is left goes to the pool.
        </p>
      )}
      {missing}
    </>
  )
}

/**
 * One position: its market and side, then its figures, then what it would
 * make or lose and its Close. Wide, the first line holds the market, size,
 * entry, liquidation price and result; the second the side, margin, mark,
 * what closing pays and the Close. On a phone each figure has its name above.
 */
function Position({
  held,
  busy,
  onClose,
  onMarket,
}: {
  held: HeldPosition
  busy: string | null
  onClose: (position: HeldPosition) => void
  onMarket: (info: PerpsMarketInfo) => void
}) {
  const { info, position, quote, market } = held
  const price = (value: bigint) => usd(value, info.digits)
  // In the order both layouts read them: across, then the second line.
  const figures: { label: string; value: string; tone?: string }[] = [
    { label: 'Size', value: dollars(position.size) },
    { label: 'Entry', value: price(position.entryPrice) },
    { label: 'Liq. price', value: quote ? price(quote.liquidationPrice) : '—', tone: quote?.liquidatable ? DOWN_TEXT : undefined },
    { label: 'Margin', value: dollars(position.collateral) },
    { label: 'Mark', value: quote ? price(quote.price) : '—' },
    { label: 'Close pays', value: quote ? dollars(wholeCents(quote.equity)) : '—' },
  ]

  return (
    <li className="veil-position">
      <div className="veil-position__market">
        <Pair position={held} onMarket={onMarket} />
        <SideBadge long={position.long} leverage={market ? leverageOf(position, market.config) : undefined} />
      </div>
      <dl className="veil-position__figures">
        {figures.map(({ label, value, tone }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={tone}>{value}</dd>
          </div>
        ))}
      </dl>
      <p className={`veil-position__result ${signTone(quote?.pnl ?? null)}`}>
        {quote ? `${signedDollars(quote.pnl)} (${roe(quote.pnl, position.collateral)})` : 'No price'}
      </p>
      <div className="veil-position__close">
        <button
          type="button"
          className="veil-btn veil-btn--sm veil-btn--line"
          aria-label={`Close ${pairOf(info)} position ${position.id}`}
          disabled={busy !== null || !quote}
          onClick={() => onClose(held)}
        >
          {busy === closingKey(info, position.id) ? 'Closing…' : 'Close'}
        </button>
      </div>
    </li>
  )
}

const tradeName = { opened: 'Opened', closed: 'Closed', liquidated: 'Liquidated' } as const

function Trades({
  info,
  trades,
  failed,
  owner,
}: {
  info: PerpsMarketInfo
  trades: MarketTrade[] | null
  failed: boolean
  owner: string | null
}) {
  if (trades === null) {
    if (!failed) return <Reading rows={5} />
    return <p className="veil-text py-7">The market’s trades could not be read just now.</p>
  }
  if (trades.length === 0) {
    return <p className="veil-text py-7">No {pairOf(info)} trades in the last day.</p>
  }

  return (
    <div className="overflow-x-auto">
      <table className="veil-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Trade</th>
            <th>Size</th>
            <th>Price</th>
            <th>Result</th>
            <th>Trader</th>
          </tr>
        </thead>
        <tbody>
          {trades.slice(0, 50).map((t) => (
            <tr key={`${t.txHash}-${t.kind}-${t.id}`}>
              <td>
                <a href={explorer('tx', t.txHash)} target="_blank" rel="noreferrer" className="veil-inline">
                  {tradeTime(t.at)}
                </a>
              </td>
              <td>
                <span className="mr-2">
                  {tradeName[t.kind]} #{t.id.toString()}
                </span>
                {t.long !== null && <SideBadge long={t.long} />}
              </td>
              <td>{t.size !== null ? dollars(t.size) : '—'}</td>
              <td>{usd(t.price, info.digits)}</td>
              <td className={t.kind === 'closed' ? signTone(t.pnl) : t.kind === 'liquidated' ? DOWN_TEXT : 'text-muted'}>
                {t.kind === 'closed' && t.amount !== null
                  ? `${signedDollars(t.pnl ?? 0n)}, paid ${dollars(wholeCents(t.amount))}`
                  : t.kind === 'liquidated'
                    ? 'Liquidated'
                    : '—'}
              </td>
              <td className={owner === t.owner ? 'font-semibold' : 'veil-mono text-muted'}>{owner === t.owner ? 'You' : shortAddress(t.owner)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Rules({ info, market }: { info: PerpsMarketInfo; market: PerpsMarket }) {
  const c = market.config
  const rows: [string, string][] = [
    ['Price', `The price guard’s median of ${listed(info.sources)}`],
    ['Collateral', 'USDC (on testnet, test USDC)'],
    ['Leverage', `1x to ${c.maxLeverage}x`],
    ['Trading fee', `${bpsPercent(c.feeBps)} of the size to open, and again to close`],
    ['Holding fee', `${bpsPercent(c.holdBpsPerDay)} of the size a day, by the second`],
    ['Liquidation', `When a position is worth ${bpsPercent(c.maintBps)} of its size; the liquidator earns ${bpsPercent(c.liqFeeBps)}`],
    ['Least margin', `${formatUsdc(c.minCollateral, 2)} USDC, after the opening fee`],
    ['Positions per trader', String(c.maxPositions)],
    ['Wins', 'Capped at the position’s size and paid from this market’s own pool, which always keeps that much back'],
  ]
  return (
    <dl className="veil-rows veil-rows--text">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
      <div>
        <dt>Contract</dt>
        <dd>
          <a href={explorer('contract', info.contract)} target="_blank" rel="noreferrer" className="veil-inline veil-mono">
            {shortAddress(info.contract)}
          </a>
          . No owner and no upgrade: nobody can change it. Its code is built and attested in public (SEP-55).
        </dd>
      </div>
    </dl>
  )
}
