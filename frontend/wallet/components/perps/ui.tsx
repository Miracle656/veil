/**
 * Small pieces shared by the perps screen's panels (app/perps): dense, numeric
 * and in Veil's colours, with teal for long and gains and red for short and
 * losses.
 */
import { formatPnl, formatUsdc } from '@/lib/perps'
import { formatGuardPrice } from '@/lib/priceGuard'

export const UP_TEXT = 'text-teal'
export const DOWN_TEXT = 'text-[#E5484D]'

/** A colour for a gain (teal), a loss (red) or nothing (white). */
export function signTone(value: bigint | number | null): string {
  if (value === null) return 'text-off-white'
  return value > 0 ? UP_TEXT : value < 0 ? DOWN_TEXT : 'text-off-white'
}

/** Commas in a number's whole part: "45763.56" → "45,763.56". */
export function grouped(text: string): string {
  const [whole, ...rest] = text.split('.')
  return [whole.replace(/\B(?=(\d{3})+$)/g, ','), ...rest].join('.')
}

/** A guard price as dollars, to as many decimals as its market shows: "$0.11897", "$45,763.56". */
export function usd(price: bigint, digits: number): string {
  return `$${grouped(formatGuardPrice(price, digits))}`
}

/** USDC, which the markets settle in, as dollars: the way trading screens show it. */
export function dollars(units: bigint): string {
  return `$${grouped(formatUsdc(units < 0n ? 0n : units, 2))}`
}

/** A gain or loss in dollars, with its sign: "+$0.42", "-$1.08", "$0.00". */
export function signedDollars(units: bigint): string {
  return grouped(formatPnl(units)).replace(/^([+-]?)/, '$1$$')
}

/** A day's change in percent: "+1.24%", "-0.30%". */
export function change24hText(change: number): string {
  return `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`
}

/** Names in a sentence: "Reflector, RedStone and Chainlink". */
export function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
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
