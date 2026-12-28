'use client'

/**
 * The chains USDC can come from, as Veil's server lists them for mainnet
 * (docs/CCTP_DEPOSIT.md), with those it does not have open yet greyed below
 * them, and the asking itself, which every screen that speaks of these
 * deposits shares.
 */
import { useEffect, useState } from 'react'

import { ChainMark, Soon } from '@/components/defi/ChainMark'
import { Pending } from '@/components/ui/primitives'
import { notOpenYet, type CctpNetwork, type SourceChain } from '@/lib/cctpChains'
import { fetchDeliveryInfo, offeredChains, type DeliveryInfo } from '@/lib/cctpDeposit'

/** How long to wait before asking again after no answer: longer each time in a row, then every 30 seconds. */
const ASK_AGAIN_MS = [5_000, 10_000, 20_000, 30_000]

/**
 * What Veil's server says about deposits to `network`: undefined until it has
 * answered, and null when it says it does not deliver there. While it cannot
 * be reached that stays unknown, `unreachable` says so, and it is asked again
 * quietly. Nothing is asked while `network` is null.
 */
export function useDeliveryInfo(network: CctpNetwork | null) {
  const [info, setInfo] = useState<DeliveryInfo | null | undefined>(undefined)
  const [unreachable, setUnreachable] = useState(false)

  useEffect(() => {
    if (!network) return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let missed = 0
    const ask = () => {
      fetchDeliveryInfo(network).then(
        (answer) => {
          if (!current) return
          setInfo(answer)
          setUnreachable(false)
        },
        () => {
          if (!current) return
          setUnreachable(true)
          timer = setTimeout(ask, ASK_AGAIN_MS[Math.min(missed, ASK_AGAIN_MS.length - 1)])
          missed += 1
        },
      )
    }
    ask()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [network])

  return { info, unreachable }
}

/** Fewer chains than this are shown as they are: the shapes below are made for a list of nine. */
const FEW = 5

/**
 * `soon` are the chains that are not open yet, greyed below the others.
 * `whole` shows every chain; otherwise the list runs off the foot of its block.
 */
export function ChainList({
  chains,
  soon = [],
  whole,
}: {
  chains: readonly SourceChain[]
  soon?: readonly SourceChain[]
  whole: boolean
}) {
  const shape = chains.length + soon.length < FEW ? ' is-short' : whole ? ' is-whole' : ''
  return (
    <ul className={`veil-piece on-ink veil-chainlist${shape}`} aria-label={soon.length > 0 ? 'Which chains are open' : 'Chains it can come from'}>
      {chains.map((chain) => (
        <li key={chain.domain}>
          <ChainMark domain={chain.domain} size={28} />
          <span>{chain.name}</span>
          <span>{chain.fast ? 'Fast' : 'No fee'}</span>
        </li>
      ))}
      {soon.map((chain) => (
        <li key={chain.domain} className="is-soon">
          <ChainMark domain={chain.domain} size={28} />
          <span>{chain.name}</span>
          <Soon />
        </li>
      ))}
    </ul>
  )
}

/** The chains open on mainnet now and those that are not yet, or why there are none to show. */
export function OpenChains({ whole }: { whole: boolean }) {
  const { info, unreachable } = useDeliveryInfo('mainnet')
  if (info) {
    const open = offeredChains(info)
    return <ChainList chains={open} soon={notOpenYet(open)} whole={whole} />
  }
  return (
    <p className="veil-piece on-ink veil-small" role="status">
      {info === null ? (
        'None right now: Veil is not bringing in USDC from other chains on mainnet.'
      ) : unreachable ? (
        'Veil could not reach its server to ask which chains are open. It will ask again.'
      ) : (
        <Pending label="Asking which chains are open" />
      )}
    </p>
  )
}
