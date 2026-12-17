/**
 * Pieces the working DeFi screens share (app/perps, app/agent-limits): panels,
 * figures, and links to what they name on the testnet explorer.
 */
import type { ReactNode } from 'react'

export const panel = 'bg-surface border border-border-dim rounded-[16px]'
export const tabularNums = 'tabular-nums'

/** G…, C… addresses and hashes shortened: "GBWG…IG2G". */
export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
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

/** One figure in the bar across a screen's top. */
export function Stat({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="min-w-0 lg:shrink-0">
      <p className="text-[11px] text-white/40 whitespace-nowrap">{label}</p>
      <p className={`text-[13px] text-off-white whitespace-nowrap mt-0.5 ${tabularNums} ${className}`}>{children}</p>
    </div>
  )
}
