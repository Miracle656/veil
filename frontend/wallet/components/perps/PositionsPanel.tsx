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

/** Columns kept for the widest screens. */
const wideOnly = 'max-2xl:hidden'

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
  /** The trader's positions in every market, oldest first. */
  positions: HeldPosition[]
  /** Some market's positions are being read for the first time. */
  positionsPending: boolean
  /** The markets whose positions have never been read, because it failed. */
  positionsUnread: PerpsMarketInfo[]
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
    <section aria-label="Positions and trades" data-area={area}>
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
  unread: PerpsMarketInfo[]
  busy: string | null
  onClose: (position: HeldPosition) => void
  onMarket: (info: PerpsMarketInfo) => void
}) {
  if (positions.length === 0 && pending) return <Reading rows={2} />

  const missing = unread.length > 0 && (
    <p className="veil-small py-4">Your {listed(unread.map(pairOf))} positions could not be read just now.</p>
  )
  if (positions.length === 0) {
    return missing || <p className="veil-text py-7">No open positions. Open one with the ticket.</p>
  }

  const key = ({ info, position }: HeldPosition) => `${info.slug}-${position.id}`
  const leverage = ({ position, market }: HeldPosition) => (market ? leverageOf(position, market.config) : undefined)
  const close = (p: HeldPosition) => (
    <button
      type="button"
      className="vw-pill"
      aria-label={`Close ${pairOf(p.info)} position ${p.position.id}`}
      disabled={busy !== null || !p.quote}
      onClick={() => onClose(p)}
    >
      {busy === closingKey(p.info, p.position.id) ? 'Closing…' : 'Close'}
    </button>
  )
  const due = positions.filter((p) => p.quote?.liquidatable).map((p) => `${pairOf(p.info)} #${p.position.id}`)

  return (
    <>
      {/* Wide screens: a table. */}
      <div className="max-md:hidden overflow-x-auto">
        <table className="veil-table">
          <thead>
            <tr>
              <th>Market</th>
              <th>Size</th>
              <th className={wideOnly}>Margin</th>
              <th>Entry</th>
              <th className={wideOnly}>Mark</th>
              <th>Liq. price</th>
              <th>PnL (ROE)</th>
              <th>Close pays</th>
              <th className="is-pinned">
                <span className="sr-only">Close</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => {
              const { info, position, quote } = p
              const price = (value: bigint) => usd(value, info.digits)
              return (
                <tr key={key(p)}>
                  <td>
                    <span className="mr-2">
                      <Pair position={p} onMarket={onMarket} />
                    </span>
                    <SideBadge long={position.long} leverage={leverage(p)} />
                  </td>
                  <td>{dollars(position.size)}</td>
                  <td className={wideOnly}>{dollars(position.collateral)}</td>
                  <td>{price(position.entryPrice)}</td>
                  <td className={wideOnly}>{quote ? price(quote.price) : '—'}</td>
                  <td className={quote?.liquidatable ? DOWN_TEXT : undefined}>{quote ? price(quote.liquidationPrice) : '—'}</td>
                  <td className={`font-semibold ${signTone(quote?.pnl ?? null)}`}>
                    {quote ? `${signedDollars(quote.pnl)} (${roe(quote.pnl, position.collateral)})` : 'No price'}
                  </td>
                  <td>{quote ? dollars(wholeCents(quote.equity)) : '—'}</td>
                  <td className="is-pinned">{close(p)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Phones: one under another. */}
      <div className="md:hidden veil-list">
        {positions.map((p) => {
          const { info, position, quote } = p
          const price = (value: bigint) => usd(value, info.digits)
          return (
            <div key={key(p)} className="py-5">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <Pair position={p} onMarket={onMarket} />
                  <SideBadge long={position.long} leverage={leverage(p)} />
                </span>
                <span className={`font-semibold tabular-nums ${signTone(quote?.pnl ?? null)}`}>
                  {quote ? `${signedDollars(quote.pnl)} (${roe(quote.pnl, position.collateral)})` : 'No price'}
                </span>
              </div>
              <dl className="veil-stats veil-stats--plain mt-4">
                <div>
                  <dt>Size</dt>
                  <dd>{dollars(position.size)}</dd>
                </div>
                <div>
                  <dt>Entry</dt>
                  <dd>{price(position.entryPrice)}</dd>
                </div>
                <div>
                  <dt>Liq. price</dt>
                  <dd className={quote?.liquidatable ? DOWN_TEXT : undefined}>{quote ? price(quote.liquidationPrice) : '—'}</dd>
                </div>
                <div>
                  <dt>Margin</dt>
                  <dd>{dollars(position.collateral)}</dd>
                </div>
                <div>
                  <dt>Mark</dt>
                  <dd>{quote ? price(quote.price) : '—'}</dd>
                </div>
                <div>
                  <dt>Close pays</dt>
                  <dd>{quote ? dollars(wholeCents(quote.equity)) : '—'}</dd>
                </div>
              </dl>
              <div className="mt-4">{close(p)}</div>
            </div>
          )
        })}
      </div>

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
