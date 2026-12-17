/**
 * Small pieces shared by the perps screen's panels (app/perps): dense, numeric
 * and in Veil's colours, with teal for long and gains and red for short and
 * losses.
 */
import type { ReactNode } from 'react'

import { formatGuardPrice } from '@/lib/priceGuard'

export const UP_TEXT = 'text-teal'
export const DOWN_TEXT = 'text-[#E5484D]'

export const panel = 'bg-surface border border-border-dim rounded-[16px]'
export const tabularNums = 'tabular-nums'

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

/** G…, C… addresses shortened: "GBWG…IG2G". */
export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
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

export const explorer = (kind: 'tx' | 'contract' | 'account', id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`

/** A label and its value on one line, as in an order ticket. */
export function Row({ label, children, className = '' }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`flex justify-between items-baseline gap-4 py-[5px] text-[12px] ${className}`}>
      <span className="text-white/45">{label}</span>
      <span className={`text-off-white text-right ${tabularNums}`}>{children}</span>
    </div>
  )
}

/** One figure in the market bar. */
export function Stat({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="min-w-0 lg:shrink-0">
      <p className="text-[11px] text-white/40 whitespace-nowrap">{label}</p>
      <p className={`text-[13px] text-off-white whitespace-nowrap mt-0.5 ${tabularNums} ${className}`}>{children}</p>
    </div>
  )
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
