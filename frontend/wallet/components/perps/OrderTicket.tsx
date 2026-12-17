'use client'

/**
 * The perps screen's order ticket for a market: long or short, leverage, how
 * much USDC to put in, what that opens, and the button that opens it.
 */
import { Row, panel, tabularNums } from '@/components/defi/screen'
import { Pending } from '@/components/ui/primitives'
import { formatUsdc, percentFrom, wholeCents, type OpenPreview } from '@/lib/perps'
import type { PerpsMarketInfo } from '@/lib/perpsMarkets'

import { priceNumber, usd } from './ui'

export type Side = 'long' | 'short'

/** The leverage the ticket offers; each testnet market allows 1x to 10x. */
export const LEVERAGES = [1, 2, 3, 5, 10] as const
const SHARES = [25, 50, 75, 100] as const

export function OrderTicket({
  info,
  side,
  onSide,
  leverage,
  onLeverage,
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
    <section aria-label="Open a position" data-area={area} className={`${panel} p-4 min-w-0`}>
      <div role="radiogroup" aria-label="Long or short" className="grid grid-cols-2 gap-1 p-1 rounded-[12px] bg-surface-md">
        {(['long', 'short'] as const).map((s) => {
          const on = side === s
          const fill = s === 'long' ? 'bg-teal' : 'bg-[#E5484D]'
          return (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onSide(s)}
              className={`py-2 rounded-[9px] text-[13px] font-semibold transition-colors ${
                on ? `${fill} text-near-black` : 'text-white/55 hover:text-off-white'
              }`}
            >
              {s === 'long' ? 'Long' : 'Short'}
            </button>
          )
        })}
      </div>
      <p className="mt-2 text-[11px] text-white/40">Gains when {info.code}’s price {long ? 'rises' : 'falls'}.</p>

      <div className="mt-4 flex items-center justify-between text-[12px]">
        <span className="text-white/45">Leverage</span>
        <span className={`text-off-white font-semibold ${tabularNums}`}>{leverage}x</span>
      </div>
      <div role="radiogroup" aria-label="Leverage" className="mt-2 grid grid-cols-5 gap-1">
        {LEVERAGES.map((l) => {
          const on = leverage === l
          return (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onLeverage(l)}
              className={`py-1.5 rounded-[8px] border text-[12px] ${tabularNums} transition-colors ${
                on ? 'border-gold text-gold bg-[rgba(253,218,36,0.08)]' : 'border-border-dim text-white/55 hover:text-off-white'
              }`}
            >
              {l}x
            </button>
          )
        })}
      </div>

      <div className="mt-4 flex justify-between text-[12px]">
        <label htmlFor="perps-margin" className="text-white/45">
          Margin
        </label>
        <span className="text-white/45">
          Available{' '}
          <span className={`text-off-white ${tabularNums}`}>
            {heldPending ? <Pending width="2.8em" /> : held === undefined ? '—' : held === null ? '0.00' : formatUsdc(wholeCents(held), 2)} USDC
          </span>
        </span>
      </div>
      <div className="mt-2 flex items-center rounded-[10px] border border-border-dim bg-surface-md focus-within:border-gold">
        <input
          id="perps-margin"
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(e) => onAmount(e.target.value)}
          className={`flex-1 min-w-0 bg-transparent px-3 py-2.5 text-[15px] text-off-white outline-none ${tabularNums}`}
        />
        <span className="pr-3 text-[12px] text-white/45">USDC</span>
      </div>
      <div className="mt-2 grid grid-cols-4 gap-1">
        {SHARES.map((p) => (
          <button
            key={p}
            type="button"
            disabled={!held}
            onClick={() => onShare(p)}
            className="py-1.5 rounded-[8px] border border-border-dim text-[11px] text-white/55 hover:text-off-white disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {p === 100 ? 'Max' : `${p}%`}
          </button>
        ))}
      </div>

      <div className="mt-4 pt-2 border-t border-border-dim">
        <Row label="Position size">
          {preview ? `${formatUsdc(preview.size, 2)} USDC` : none}
          {sizeInAsset && (
            <span className="block text-[11px] text-white/40">
              ≈ {sizeInAsset} {info.code}
            </span>
          )}
        </Row>
        <Row label="Entry price">{price !== null ? usd(price, info.digits) : none}</Row>
        <Row label="Liquidation price">
          {preview && liquidationMove !== null ? (
            <>
              <span className="text-[#FF8A80]">{usd(preview.liquidationPrice, info.digits)}</span>{' '}
              <span className="text-white/40">
                ({liquidationMove > 0 ? '+' : ''}
                {liquidationMove.toFixed(1)}%)
              </span>
            </>
          ) : (
            none
          )}
        </Row>
        <Row label="Opening fee">{preview ? `${formatUsdc(preview.openFee)} USDC` : none}</Row>
        <Row label="Closing fee">{preview ? `${formatUsdc(preview.closeFee)} USDC` : none}</Row>
        <Row label="Holding fee">{preview ? `${formatUsdc(preview.holdFeePerDay)} USDC a day` : none}</Row>
      </div>

      {problem && (
        <p className="mt-3 text-[12px] leading-relaxed text-[#FF8A80]" role="alert">
          {problem}
        </p>
      )}
      {short && (
        <button
          type="button"
          onClick={onTestUsdc}
          disabled={busy !== null}
          className="mt-3 w-full py-2.5 rounded-[12px] border border-gold text-gold text-[13px] font-semibold hover:bg-[rgba(253,218,36,0.08)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {busy === 'faucet' ? 'Getting test USDC…' : testUsdcLabel}
        </button>
      )}

      <button
        type="button"
        onClick={onOpen}
        disabled={!ready || !!problem || busy !== null}
        className={`mt-4 w-full py-3 rounded-[12px] text-[14px] font-semibold text-near-black transition-opacity disabled:opacity-40 disabled:cursor-not-allowed ${
          long ? 'bg-teal hover:opacity-90' : 'bg-[#E5484D] hover:opacity-90'
        }`}
      >
        {busy === 'open' ? 'Opening…' : `Open ${leverage}x ${side}`}
      </button>
      <p className="mt-2 text-[11px] leading-relaxed text-white/40">
        Your passkey confirms it. Test USDC has no value; the network fee is paid in test XLM.
      </p>
    </section>
  )
}
