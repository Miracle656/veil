'use client'

/**
 * Below the chart: the trader's open positions, the market's recent trades,
 * and the market's rules, as tabs.
 */
import { explorer, panel, shortAddress, tabularNums } from '@/components/defi/screen'
import { PendingRows } from '@/components/ui/primitives'
import {
  TESTNET_PERPS_MARKET,
  formatPnl,
  formatUsdc,
  leverageOf,
  wholeCents,
  type PerpsHolding,
  type PerpsMarket,
} from '@/lib/perps'
import type { MarketTrade } from '@/lib/perpsMarketData'

import { DOWN_TEXT, SideBadge, bpsPercent, signTone, usd } from './ui'

export type PositionsTab = 'positions' | 'trades' | 'info'

const head = 'px-2.5 py-2 text-left text-[11px] font-normal text-white/40 whitespace-nowrap'
const cell = `px-2.5 py-2.5 text-[12px] text-off-white whitespace-nowrap ${tabularNums}`
/** Columns the market bar already shows for this one market, kept for the widest screens. */
const wideOnly = 'hidden 2xl:table-cell'
/** The Close button stays in view when a narrow table scrolls sideways. */
const pinned = 'sticky right-0 bg-[var(--surface-raised)] shadow-[-8px_0_12px_-10px_rgba(0,0,0,0.6)]'
/** USDC, which the market settles in, as dollars: the way trading screens show it. */
const dollars = (units: bigint) => `$${formatUsdc(units < 0n ? 0n : units, 2)}`
/** A gain or loss in dollars, with its sign: "+$0.42", "-$1.08", "$0.00". */
const signedDollars = (units: bigint) => formatPnl(units).replace(/^([+-]?)/, '$1$$')

/** A trade's time; its date too when it was not today. */
function tradeTime(iso: string): string {
  const at = new Date(iso)
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  if (at.toDateString() === new Date().toDateString()) return time
  return `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`
}
const closeButton =
  'px-3 py-1 rounded-pill border border-border-dim text-[12px] text-off-white hover:border-gold transition-colors disabled:opacity-40 disabled:cursor-not-allowed'

/** A gain or loss as a share of what is in the position: "+2.4%". */
function roe(pnl: bigint, collateral: bigint): string {
  if (collateral <= 0n) return ''
  const percent = Number((pnl * 10_000n) / collateral) / 100
  return `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`
}

export function PositionsPanel({
  tab,
  onTab,
  holdings,
  holdingsFailed,
  market,
  busy,
  onClose,
  trades,
  tradesFailed,
  owner,
  area,
}: {
  tab: PositionsTab
  onTab: (tab: PositionsTab) => void
  holdings: PerpsHolding[] | null
  holdingsFailed: boolean
  market: PerpsMarket | null
  busy: string | null
  onClose: (holding: PerpsHolding) => void
  trades: MarketTrade[] | null
  tradesFailed: boolean
  owner: string | null
  /** Where the page's grid puts it. */
  area?: string
}) {
  const tabs: { key: PositionsTab; label: string }[] = [
    { key: 'positions', label: holdings && holdings.length > 0 ? `Positions (${holdings.length})` : 'Positions' },
    { key: 'trades', label: 'Market trades' },
    { key: 'info', label: 'Market rules' },
  ]

  return (
    <section aria-label="Positions and trades" data-area={area} className={`${panel} flex flex-col min-h-[200px] min-w-0`}>
      <div role="tablist" aria-label="Positions and trades" className="flex gap-5 px-4 border-b border-border-dim overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => onTab(t.key)}
            className={`py-3 -mb-px border-b-2 text-[12px] whitespace-nowrap transition-colors ${
              tab === t.key ? 'border-gold text-off-white' : 'border-transparent text-white/50 hover:text-white/80'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" className="flex-1 min-w-0">
        {tab === 'positions' && <Positions holdings={holdings} failed={holdingsFailed} market={market} busy={busy} onClose={onClose} />}
        {tab === 'trades' && <Trades trades={trades} failed={tradesFailed} owner={owner} />}
        {tab === 'info' && market && <Rules market={market} />}
      </div>
    </section>
  )
}

/** A list that has not been read: rows of skeleton while it is, a sentence once it could not be. */
function Unread({ failed, what, rows }: { failed: boolean; what: string; rows: number }) {
  if (failed) return <p className="px-4 py-6 text-[12px] text-white/45">{what} could not be read just now.</p>
  return (
    <div className="px-4 py-1">
      <PendingRows count={rows} className="is-dense" />
    </div>
  )
}

function Positions({
  holdings,
  failed,
  market,
  busy,
  onClose,
}: {
  holdings: PerpsHolding[] | null
  failed: boolean
  market: PerpsMarket | null
  busy: string | null
  onClose: (holding: PerpsHolding) => void
}) {
  if (holdings === null) return <Unread failed={failed} what="Your positions" rows={2} />
  if (holdings.length === 0) {
    return <p className="px-4 py-8 text-center text-[12px] text-white/45">No open positions. Open one with the ticket.</p>
  }

  const closeLabel = (h: PerpsHolding) => (busy === `close-${h.position.id}` ? 'Closing…' : 'Close')
  const leverage = (h: PerpsHolding) => (market ? leverageOf(h.position, market.config) : undefined)
  const due = holdings.filter((h) => h.quote?.liquidatable).map((h) => `#${h.position.id}`)

  return (
    <>
      {/* Wide screens: a table. */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-border-dim">
              <th className={head}>Market</th>
              <th className={head}>Size</th>
              <th className={`${head} ${wideOnly}`}>Margin</th>
              <th className={head}>Entry</th>
              <th className={`${head} ${wideOnly}`}>Mark</th>
              <th className={head}>Liq. price</th>
              <th className={head}>PnL (ROE)</th>
              <th className={head}>Close pays</th>
              <th className={`${head} ${pinned}`}>
                <span className="sr-only">Close</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {holdings.map((h) => {
              const { position, quote } = h
              return (
                <tr key={position.id.toString()} className="border-b border-[rgba(255,255,255,0.04)] last:border-b-0">
                  <td className={cell}>
                    <span className="mr-2">
                      XLM-USD <span className="text-white/45">#{position.id.toString()}</span>
                    </span>
                    <SideBadge long={position.long} leverage={leverage(h)} />
                  </td>
                  <td className={cell}>{dollars(position.size)}</td>
                  <td className={`${cell} ${wideOnly}`}>{dollars(position.collateral)}</td>
                  <td className={cell}>{usd(position.entryPrice)}</td>
                  <td className={`${cell} ${wideOnly}`}>{quote ? usd(quote.price) : '—'}</td>
                  <td className={`${cell} ${quote?.liquidatable ? DOWN_TEXT : ''}`}>{quote ? usd(quote.liquidationPrice) : '—'}</td>
                  <td className={`${cell} ${signTone(quote?.pnl ?? null)}`}>
                    {quote ? `${signedDollars(quote.pnl)} (${roe(quote.pnl, position.collateral)})` : 'No price'}
                  </td>
                  <td className={cell}>{quote ? dollars(wholeCents(quote.equity)) : '—'}</td>
                  <td className={`${cell} ${pinned} text-right`}>
                    <button
                      type="button"
                      className={closeButton}
                      aria-label={`Close position ${position.id}`}
                      disabled={busy !== null || !quote}
                      onClick={() => onClose(h)}
                    >
                      {closeLabel(h)}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Phones: one card each. */}
      <div className="md:hidden flex flex-col">
        {holdings.map((h) => {
          const { position, quote } = h
          return (
            <div key={position.id.toString()} className="px-4 py-3 border-b border-[rgba(255,255,255,0.05)] last:border-b-0">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 text-[13px] text-off-white">
                  <span>
                    XLM-USD <span className="text-white/45">#{position.id.toString()}</span>
                  </span>
                  <SideBadge long={position.long} leverage={leverage(h)} />
                </span>
                <span className={`text-[13px] ${tabularNums} ${signTone(quote?.pnl ?? null)}`}>
                  {quote ? `${signedDollars(quote.pnl)} (${roe(quote.pnl, position.collateral)})` : 'No price'}
                </span>
              </div>
              <dl className={`mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 text-[11px] ${tabularNums}`}>
                <div>
                  <dt className="text-white/40">Size</dt>
                  <dd className="text-off-white">{dollars(position.size)}</dd>
                </div>
                <div>
                  <dt className="text-white/40">Entry</dt>
                  <dd className="text-off-white">{usd(position.entryPrice)}</dd>
                </div>
                <div>
                  <dt className="text-white/40">Liq. price</dt>
                  <dd className={quote?.liquidatable ? DOWN_TEXT : 'text-off-white'}>{quote ? usd(quote.liquidationPrice) : '—'}</dd>
                </div>
                <div>
                  <dt className="text-white/40">Margin</dt>
                  <dd className="text-off-white">{dollars(position.collateral)}</dd>
                </div>
                <div>
                  <dt className="text-white/40">Mark</dt>
                  <dd className="text-off-white">{quote ? usd(quote.price) : '—'}</dd>
                </div>
                <div>
                  <dt className="text-white/40">Close pays</dt>
                  <dd className="text-off-white">{quote ? dollars(wholeCents(quote.equity)) : '—'}</dd>
                </div>
              </dl>
              <button
                type="button"
                className={`${closeButton} mt-3`}
                aria-label={`Close position ${position.id}`}
                disabled={busy !== null || !quote}
                onClick={() => onClose(h)}
              >
                {closeLabel(h)}
              </button>
            </div>
          )
        })}
      </div>

      {due.length > 0 && (
        <p className={`px-4 pb-3 text-[12px] ${DOWN_TEXT}`} role="alert">
          {due.length === 1 ? `Position ${due[0]} has reached its` : `Positions ${due.join(', ')} have reached their`} liquidation
          price: anyone can now close {due.length === 1 ? 'it' : 'them'} for a small reward, and most of what is left goes to
          the pool.
        </p>
      )}
    </>
  )
}

const tradeName = { opened: 'Opened', closed: 'Closed', liquidated: 'Liquidated' } as const

function Trades({ trades, failed, owner }: { trades: MarketTrade[] | null; failed: boolean; owner: string | null }) {
  if (trades === null) return <Unread failed={failed} what="The market’s trades" rows={5} />
  if (trades.length === 0) return <p className="px-4 py-8 text-center text-[12px] text-white/45">No trades in the last day.</p>

  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead>
          <tr className="border-b border-border-dim">
            <th className={head}>Time</th>
            <th className={head}>Trade</th>
            <th className={head}>Size</th>
            <th className={head}>Price</th>
            <th className={head}>Result</th>
            <th className={head}>Trader</th>
          </tr>
        </thead>
        <tbody>
          {trades.slice(0, 50).map((t) => (
            <tr key={`${t.txHash}-${t.kind}-${t.id}`} className="border-b border-[rgba(255,255,255,0.04)] last:border-b-0">
              <td className={`${cell} text-white/55`}>
                <a href={explorer('tx', t.txHash)} target="_blank" rel="noreferrer" className="hover:text-gold">
                  {tradeTime(t.at)}
                </a>
              </td>
              <td className={cell}>
                <span className="mr-2">
                  {tradeName[t.kind]} #{t.id.toString()}
                </span>
                {t.long !== null && <SideBadge long={t.long} />}
              </td>
              <td className={cell}>{t.size !== null ? dollars(t.size) : '—'}</td>
              <td className={cell}>{usd(t.price)}</td>
              <td className={`${cell} ${t.kind === 'closed' ? signTone(t.pnl) : t.kind === 'liquidated' ? DOWN_TEXT : 'text-white/45'}`}>
                {t.kind === 'closed' && t.amount !== null
                  ? `${signedDollars(t.pnl ?? 0n)}, paid ${dollars(wholeCents(t.amount))}`
                  : t.kind === 'liquidated'
                    ? 'Liquidated'
                    : '—'}
              </td>
              <td className={`${cell} text-white/55`}>{owner === t.owner ? <span className="text-gold">You</span> : shortAddress(t.owner)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Rules({ market }: { market: PerpsMarket }) {
  const c = market.config
  const rows: [string, string][] = [
    ['Price', 'The price guard’s median of Reflector, RedStone and Chainlink'],
    ['Collateral', 'USDC (on testnet, test USDC)'],
    ['Leverage', `1x to ${c.maxLeverage}x`],
    ['Trading fee', `${bpsPercent(c.feeBps)} of the size to open, and again to close`],
    ['Holding fee', `${bpsPercent(c.holdBpsPerDay)} of the size a day, by the second`],
    ['Liquidation', `When a position is worth ${bpsPercent(c.maintBps)} of its size; the liquidator earns ${bpsPercent(c.liqFeeBps)}`],
    ['Least margin', `${formatUsdc(c.minCollateral, 2)} USDC, after the opening fee`],
    ['Positions per trader', String(c.maxPositions)],
    ['Wins', 'Capped at the position’s size and paid from the pool, which always keeps that much back'],
  ]
  return (
    <div className="px-4 py-3">
      <dl className="grid sm:grid-cols-[160px_1fr] gap-x-4 gap-y-2 text-[12px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-white/45">{k}</dt>
            <dd className="text-off-white">{v}</dd>
          </div>
        ))}
        <div className="contents">
          <dt className="text-white/45">Contract</dt>
          <dd className="text-off-white">
            <a href={explorer('contract', TESTNET_PERPS_MARKET)} target="_blank" rel="noreferrer" className="text-gold hover:underline">
              {shortAddress(TESTNET_PERPS_MARKET)}
            </a>
            . No owner and no upgrade: nobody can change it. Its code is built and attested in public (SEP-55).
          </dd>
        </div>
      </dl>
    </div>
  )
}
