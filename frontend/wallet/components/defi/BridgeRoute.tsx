/**
 * The stops USDC makes on its way in from another chain: the chain it leaves,
 * Circle, and this wallet. While a transfer is under way the stop it has
 * reached is ringed and the stretch to the next one moves.
 */
import { BadgeCheck, ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'

import { ChainMark } from '@/components/defi/ChainMark'
import { VeilMark } from '@/components/ui/VeilMark'
import type { SourceChain } from '@/lib/cctpChains'

/** Where a transfer is: none yet, leaving its chain, being confirmed and delivered, or here. */
export type BridgeStage = 'rest' | 'leaving' | 'crossing' | 'arrived'

/** The stop a transfer is at. It is past those before it, and at the last one it is done. */
const AT_STOP: Record<BridgeStage, number> = { rest: -1, leaving: 0, crossing: 1, arrived: 3 }

export function BridgeRoute({
  stage = 'rest',
  from,
  onPick,
  locked = false,
}: {
  stage?: BridgeStage
  from: SourceChain
  /** Choose another chain to come from. Without it, the first stop is only a name. */
  onPick?: () => void
  /** It cannot be chosen now. The button stays, so the focus it holds is not lost. */
  locked?: boolean
}) {
  const now = AT_STOP[stage]
  const stops: { mark: ReactNode; name: ReactNode; does: string }[] = [
    {
      mark: <ChainMark domain={from.domain} size={26} />,
      name: onPick ? (
        <button type="button" aria-haspopup="dialog" aria-disabled={locked || undefined} onClick={onPick}>
          <strong>{from.name}</strong>
          <ChevronDown size={18} aria-hidden="true" />
        </button>
      ) : (
        <strong>{from.name}</strong>
      ),
      does: 'You approve it in your EVM wallet.',
    },
    {
      mark: <BadgeCheck size={24} strokeWidth={1.75} aria-hidden="true" />,
      name: <strong>Circle</strong>,
      does: `Confirms it left ${from.name}.`,
    },
    {
      mark: <VeilMark size={30} />,
      name: <strong>Your wallet</strong>,
      does: 'Veil delivers it and pays the Stellar fee.',
    },
  ]
  return (
    <ol data-area="side" className="veil-way" aria-label="The way in">
      {stops.map(({ mark, name, does }, i) => (
        <li key={i} data-state={now < 0 ? undefined : i < now ? 'done' : i === now ? 'now' : undefined}>
          <span className="veil-way__stop">{mark}</span>
          <div>
            {name}
            <p className="veil-small">{does}</p>
          </div>
        </li>
      ))}
    </ol>
  )
}
