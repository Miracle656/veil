/**
 * Pieces the working DeFi screens share (app/perps, app/agent-limits): figures
 * beside their names, and links to what they name on the network's explorer.
 */
import type { ReactNode } from 'react'

import { getNetworkName } from '@/lib/network'

export const tabularNums = 'tabular-nums'

/** G…, C… addresses and hashes shortened: "GBWG…IG2G". */
export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}

export const explorer = (kind: 'tx' | 'contract' | 'account' | 'liquidity-pool', id: string, network = getNetworkName()) =>
  `https://stellar.expert/explorer/${network === 'mainnet' ? 'public' : 'testnet'}/${kind}/${id}`

/** "14:05", as this device writes it. */
export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** A label and its value on one line, in a `veil-rows` list. */
export function Row({ label, children, className = '' }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/** One figure in the line across a screen's top, in a `veil-stats` list. */
export function Stat({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={className}>{children}</dd>
    </div>
  )
}
