'use client'

/**
 * The perps screen's order ticket for a market: long or short, leverage, how
 * much USDC to put in, what that opens, and the button that opens it.
 */
import { Row } from '@/components/defi/screen'
import { Pending } from '@/components/ui/primitives'
import { TestFeesNote } from '@/components/ui/TestFeesNote'
import { formatUsdc, percentFrom, wholeCents, type OpenPreview } from '@/lib/perps'
import type { PerpsMarketInfo } from '@/lib/perpsMarkets'

import { priceNumber, usd } from './ui'

export type Side = 'long' | 'short'

/** Steps of leverage a ticket offers, as far as its market allows. */
const STEPS = [1, 2, 3, 5, 10] as const
const SHARES = [25, 50, 75, 100] as const

/** The leverage to offer in a market that allows up to `max`: the steps below it, and `max` itself. */
export function leverageChoices(max: number): number[] {
  const most = Math.max(1, Math.floor(max))
  return [...STEPS.filter((step) => step < most), most]
}

export function OrderTicket({
  info,
  side,
  onSide,
  leverage,
  onLeverage,
  maxLeverage = info.maxLeverage,
  amount,
  onAmount,
  held,
  heldPending,
  pending,
  onShare,
  preview,
  price,
  problem,
  busy,
  ready,
  onOpen,
  onTestUsdc,
  testUsdcLabel,
  area,
}: {
  info: PerpsMarketInfo
  side: Side
  onSide: (side: Side) => void
  leverage: number
  onLeverage: (leverage: number) => void
  /** The most leverage the market allows: its contract's own config once read, its listing until then. */
  maxLeverage?: number
  amount: string
  onAmount: (amount: string) => void
  /** The spending account's USDC: null without a trustline, undefined while unknown. */
  held: bigint | null | undefined
  /** That balance is being read for the first time. */
  heldPending: boolean
  /** The market is being read for the first time. */
  pending: boolean
  onShare: (percent: number) => void
  preview: OpenPreview | null
  price: bigint | null
  problem: string | null
  /** What is running, if anything: 'open' while this ticket's trade is. */
  busy: string | null
  ready: boolean
  onOpen: () => void
  /** Buys test USDC for the spending account, offered here when it has too little to trade. */
  onTestUsdc: () => void
  testUsdcLabel: string
  /** Where the page's grid puts it. */
  area?: string
}) {
  const long = side === 'long'
  const short = held === null || (held !== undefined && preview !== null && held < preview.collateral + preview.openFee)
  const liquidationMove = preview && price !== null ? percentFrom(price, preview.liquidationPrice) : null
  const none = pending ? <Pending /> : '—'
  // Four digits that matter, whether that is 82.92 XLM or 0.0002166 BTC.
  const sizeInAsset =
    preview && price !== null
      ? (Number(preview.size) / 1e7 / priceNumber(price)).toLocaleString('en-US', { maximumSignificantDigits: 4 })
      : null

  return (
    <section aria-label="Open a position" data-area={area} className="veil-form on-sand">
      <div data-tour="perps-side">
        <div role="radiogroup" aria-label="Long or short" className="veil-seg veil-seg--wide" data-side={side}>
          {(['long', 'short'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => onSide(s)}>
              {s === 'long' ? 'Long' : 'Short'}
            </button>
          ))}
        </div>
        <p className="veil-hint">Gains when {info.code}’s price {long ? 'rises' : 'falls'}.</p>
      </div>

      <div data-tour="perps-margin">
        <div className="veil-form__line">
          <label htmlFor="perps-margin">Margin</label>
          <span>
            {heldPending ? <Pending width="2.8em" /> : held === undefined ? '—' : held === null ? '0.00' : formatUsdc(wholeCents(held), 2)} USDC to spend
          </span>
        </div>
        <div className="veil-form__amount">
          <input
            id="perps-margin"
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            onChange={(e) => onAmount(e.target.value)}
            className="veil-amount"
          />
          <span>USDC</span>
        </div>
        <div className="veil-form__picks">
          {SHARES.map((p) => (
            <button key={p} type="button" disabled={!held} onClick={() => onShare(p)} className="veil-chip">
              {p === 100 ? 'Max' : `${p}%`}
            </button>
          ))}
        </div>
      </div>

      <div data-tour="perps-leverage">
        <div className="veil-form__line">
          <span>Leverage</span>
          <span>{leverage}x</span>
        </div>
        <div role="radiogroup" aria-label="Leverage" className="veil-seg veil-seg--wide">
          {leverageChoices(maxLeverage).map((l) => (
            <button key={l} type="button" role="radio" aria-checked={leverage === l} onClick={() => onLeverage(l)}>
              {l}x
            </button>
          ))}
        </div>
      </div>

      <dl className="veil-rows">
        <Row label="Position size">
          {preview ? `${formatUsdc(preview.size, 2)} USDC` : none}
          {sizeInAsset && (
            <span className="veil-form__aside">
              ≈ {sizeInAsset} {info.code}
            </span>
          )}
        </Row>
        <Row label="Entry price">{price !== null ? usd(price, info.digits) : none}</Row>
        <Row label="Liquidation price">
          {preview && liquidationMove !== null ? (
            <span className="text-down">
              {usd(preview.liquidationPrice, info.digits)} ({liquidationMove > 0 ? '+' : ''}
              {liquidationMove.toFixed(1)}%)
            </span>
          ) : (
            none
          )}
        </Row>
        <Row label="Opening fee">{preview ? `${formatUsdc(preview.openFee)} USDC` : none}</Row>
        <Row label="Closing fee">{preview ? `${formatUsdc(preview.closeFee)} USDC` : none}</Row>
        <Row label="Holding fee">{preview ? `${formatUsdc(preview.holdFeePerDay)} USDC a day` : none}</Row>
      </dl>

      <div className="veil-form__go">
        {problem && (
          <p className="veil-error" role="alert">
            {problem}
          </p>
        )}
        {short && (
          <button type="button" onClick={onTestUsdc} disabled={busy !== null} className="btn-ghost">
            {busy === 'faucet' ? 'Getting test USDC…' : testUsdcLabel}
          </button>
        )}
        <button type="button" onClick={onOpen} disabled={!ready || !!problem || busy !== null} className="btn-gold">
          {busy === 'open' ? 'Opening…' : `Open ${leverage}x ${side}`}
        </button>
        <p className="veil-hint">Your passkey confirms it. Test USDC has no value, and the network fee is paid in test XLM.</p>
        <TestFeesNote className="veil-hint" />
      </div>
    </section>
  )
}
