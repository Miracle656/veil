/**
 * Small pieces shared by the perps screen's panels (app/perps): dense, numeric
 * and in Veil's colours, with teal for long and gains and red for short and
 * losses.
 */
import { formatGuardPrice } from '@/lib/priceGuard'

export const UP_TEXT = 'text-teal'
export const DOWN_TEXT = 'text-[#E5484D]'

/** A colour for a gain (teal), a loss (red) or nothing (white). */
export function signTone(value: bigint | number | null): string {
  if (value === null) return 'text-off-white'
  return value > 0 ? UP_TEXT : value < 0 ? DOWN_TEXT : 'text-off-white'
}

/** A guard price as dollars: "$0.11897". */
export function usd(price: bigint, digits = 5): string {
  return `$${formatGuardPrice(price, digits)}`
}

/** A guard price as a plain number, for the chart. */
export function priceNumber(price: bigint): number {
  return Number(price) / 1e14
}

/** How long ago a Unix-seconds time was: "40s ago", "9m ago", "2h ago". */
export function ago(seconds: number, now = Date.now() / 1000): string {
  const gone = Math.max(0, Math.round(now - seconds))
  if (gone < 60) return `${gone}s ago`
  if (gone < 3600) return `${Math.floor(gone / 60)}m ago`
  return `${Math.floor(gone / 3600)}h ago`
}

/** Basis points as a percent: 10n → "0.10%". */
export function bpsPercent(bps: bigint): string {
  return `${(Number(bps) / 100).toFixed(2)}%`
}

/** "Long 5x" in teal or "Short 10x" in red. */
export function SideBadge({ long, leverage }: { long: boolean; leverage?: number }) {
  return (
    <span
      className={`text-[11px] font-semibold px-1.5 py-[1px] rounded-[4px] ${
        long ? 'text-teal bg-[rgba(0,167,181,0.14)]' : 'text-[#E5484D] bg-[rgba(229,72,77,0.14)]'
      }`}
    >
      {long ? 'Long' : 'Short'}
      {leverage ? ` ${leverage}x` : ''}
    </span>
  )
}
