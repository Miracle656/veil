/**
 * How USDC comes in from another chain, drawn as a suspension bridge: the
 * chain it leaves at one end, Circle in the middle, this wallet at the other.
 * While a transfer is under way, the stretch it is on is lit. The picture is
 * decoration: what each stop does is said in words under it.
 */
import { BadgeCheck, ChevronDown } from 'lucide-react'

import { ChainMark } from '@/components/defi/ChainMark'
import { TokenIcon } from '@/components/ui/primitives'
import { VeilMark } from '@/components/ui/VeilMark'
import type { SourceChain } from '@/lib/cctpChains'

/** Where a transfer is: none yet, leaving its chain, being confirmed and delivered, or here. */
export type BridgeStage = 'rest' | 'leaving' | 'crossing' | 'arrived'

// The drawing, 600 by 182: the towers stand a sixth of the way in from each
// end, so the three stops line up with three equal columns of words.
const DECK = 150
const TOP = 18
const SAG = 98
const WEST = 100
const EAST = 500

/** The main cable's height at x, between the towers. */
function cableAt(x: number): number {
  const t = (x - WEST) / (EAST - WEST)
  return TOP + 4 * SAG * t * (1 - t)
}
/** The straight cables from the towers down to the ends of the deck. */
const stayAt = (x: number) => DECK - ((DECK - TOP) * Math.min(x, 600 - x)) / WEST

const HANGERS = Array.from({ length: 29 }, (_, i) => (i + 1) * 20)
  .filter((x) => x !== WEST && x !== EAST)
  .map((x) => `M${x},${(x < WEST || x > EAST ? stayAt(x) : cableAt(x)).toFixed(1)}V${DECK}`)
  .join('')
const CABLE = `M0,${DECK}L${WEST},${TOP}Q300,${TOP + 2 * SAG} ${EAST},${TOP}L600,${DECK}`

const AT_STOP: Record<BridgeStage, number> = { rest: -1, leaving: 0, crossing: 1, arrived: 2 }

export function BridgeRoute({
  stage = 'rest',
  from,
  onPick,
  locked = false,
}: {
  stage?: BridgeStage
  from: SourceChain
  /** Choose another chain to come from. Without it, the first stop is only a picture. */
  onPick?: () => void
  /** It cannot be chosen now. The button stays, so the focus it holds is not lost. */
  locked?: boolean
}) {
  const now = AT_STOP[stage]
  return (
    <div className={`veil-bridge is-${stage}`}>
      <div className="veil-bridge__span" aria-hidden="true">
        <svg viewBox="0 0 600 182" focusable="false">
          <path className="veil-bridge__hangers" d={HANGERS} />
          <path className="veil-bridge__cable" d={CABLE} pathLength={1} />
          <rect className="veil-bridge__tower" x={WEST - 4} y={TOP - 6} width={8} height={DECK - TOP + 6} rx={4} />
          <rect className="veil-bridge__tower" x={EAST - 4} y={TOP - 6} width={8} height={DECK - TOP + 6} rx={4} />
          <path className="veil-bridge__deck" d={`M0,${DECK}H600`} />
          <path className="veil-bridge__lane is-first" d={`M${WEST},${DECK}H300`} />
          <path className="veil-bridge__lane is-second" d={`M300,${DECK}H${EAST}`} />
        </svg>
        <span className="veil-bridge__coin">
          <TokenIcon code="USDC" size={22} />
        </span>
        <span className="veil-bridge__stop">
          <ChainMark domain={from.domain} size={30} />
        </span>
        <span className="veil-bridge__stop">
          <BadgeCheck size={26} strokeWidth={1.6} />
        </span>
        <span className="veil-bridge__stop is-veil">
          <VeilMark size={32} />
        </span>
      </div>
      <ol className="veil-bridge__words" aria-label="The way in">
        <li data-now={now === 0 || undefined}>
          {onPick ? (
            <button
              type="button"
              className="veil-bridge__pick"
              aria-haspopup="dialog"
              aria-disabled={locked || undefined}
              onClick={onPick}
            >
              <strong>{from.name}</strong>
              <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />
            </button>
          ) : (
            <strong>{from.name}</strong>
          )}
          <span>You approve it in your EVM wallet.</span>
        </li>
        <li data-now={now === 1 || undefined}>
          <strong>Circle</strong>
          <span>Confirms it left {from.name}.</span>
        </li>
        <li data-now={now === 2 || undefined}>
          <strong>Your wallet</strong>
          <span>Veil delivers it and pays the Stellar fee.</span>
        </li>
      </ol>
    </div>
  )
}
