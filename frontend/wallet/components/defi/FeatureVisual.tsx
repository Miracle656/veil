/**
 * The small picture of what a DeFi screen does, on its card on /defi and on
 * its own page. Perps has a live one instead (PerpsShowcase.tsx).
 *
 * A screen that is still being built is drawn in dashes with no words or
 * figures, so nothing in it can be taken for a real price or rate.
 */
import { BadgeCheck, Check, Sprout, X } from 'lucide-react'
import type { CSSProperties } from 'react'

import { ChainMark } from '@/components/defi/ChainMark'
import { VeilMark } from '@/components/ui/VeilMark'
import { BASE_SEPOLIA } from '@/lib/cctpChains'

/** USDC's way in: the other chain, Circle's transfer protocol, this wallet. */
function CrossChain() {
  return (
    <div className="veil-viz-flow">
      <span className="veil-viz-flow__node">
        <i>
          <ChainMark domain={BASE_SEPOLIA.domain} size={26} />
        </i>
        {BASE_SEPOLIA.name}
      </span>
      <span className="veil-viz-flow__wire" />
      <span className="veil-viz-flow__node">
        <i>
          <BadgeCheck size={22} strokeWidth={1.6} />
        </i>
        Circle
      </span>
      <span className="veil-viz-flow__wire" />
      <span className="veil-viz-flow__node is-veil">
        <i>
          <VeilMark size={28} />
        </i>
        Your wallet
      </span>
    </div>
  )
}

/** What the wallet decides for an agent's key: a limit, and whom it may pay. */
function AgentLimits() {
  return (
    <div className="veil-viz-policy">
      <span className="veil-viz-policy__limit">
        Daily limit
        <b />
      </span>
      <span className="veil-viz-policy__rule is-paid">
        <Check size={15} strokeWidth={2.2} />
        A shop on your list
        <em>Paid</em>
      </span>
      <span className="veil-viz-policy__rule is-refused">
        <X size={15} strokeWidth={2.2} />
        Any other shop
        <em>Refused</em>
      </span>
    </div>
  )
}

function StocksToCome() {
  return (
    <div className="veil-viz-ghost">
      <svg viewBox="0 0 300 96" preserveAspectRatio="none">
        <path
          d="M2,78 L34,66 L66,72 L98,50 L130,56 L162,34 L194,44 L226,24 L262,30 L298,10"
          vectorEffect="non-scaling-stroke"
        />
        <path d="M2,90 L298,90" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  )
}

function YieldToCome() {
  return (
    <div className="veil-viz-ghost veil-viz-ghost--bars">
      {[0.34, 0.52, 1, 0.44, 0.66].map((share, i) => (
        <span key={i} style={{ '--h': share } as CSSProperties}>
          {share === 1 ? <Sprout size={18} strokeWidth={1.6} /> : null}
        </span>
      ))}
    </div>
  )
}

export function FeatureVisual({ slug }: { slug: string }) {
  if (slug === 'cross-chain') return <CrossChain />
  if (slug === 'agent-limits') return <AgentLimits />
  if (slug === 'stocks') return <StocksToCome />
  if (slug === 'yield') return <YieldToCome />
  return null
}
