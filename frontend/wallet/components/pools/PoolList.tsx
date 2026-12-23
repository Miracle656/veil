/**
 * The pools to choose from (app/pools), largest first: Stellar's own, between
 * tokens Veil verifies, and any the person is in. Choosing one fills the
 * screen's block, components/pools/PoolTicket.tsx. None is chosen for them.
 */
import { useRef } from 'react'

import { pairName, poolPrice, type ListedPool } from '@/lib/pools/list'
import { showLargeFiat, showPrice } from '@/lib/pools/amounts'
import type { CurrencyCode } from '@/lib/currency'

import { PoolCoins } from './PoolCoins'

export function PoolList({
  pools,
  chosen,
  onChoose,
  currency,
}: {
  pools: readonly ListedPool[]
  chosen: string | null
  /** `byHand` is false for the keyboard, whose arrows choose each pool they pass. */
  onChoose: (id: string, byHand: boolean) => void
  currency: { code: CurrencyCode; rate: number }
}) {
  const byHand = useRef(false)
  return (
    <div
      role="radiogroup"
      aria-labelledby="pools-list"
      className="veil-pools-list"
      data-tour="pools-list"
      onPointerDown={() => (byHand.current = true)}
      onKeyDown={() => (byHand.current = false)}
    >
      {pools.map(({ pool, sizeUsd, takeOutOnly }, i) => (
        <label key={pool.id} className="veil-pool" data-tour={i === 0 ? 'pools-row' : undefined}>
          <input type="radio" name="pool" className="sr-only" checked={pool.id === chosen} onChange={() => onChoose(pool.id, byHand.current)} />
          <PoolCoins pool={pool} size={32} />
          <span className="veil-pool__words">
            <strong>{pairName(pool)}</strong>
            <span>
              {takeOutOnly
                ? 'Not verified by Veil. Only to take out.'
                : `1 ${pool.a.token.name} is ${showPrice(poolPrice(pool))} ${pool.b.token.name}`}
            </span>
          </span>
          {sizeUsd !== null && (
            <span className="veil-pool__size">
              <strong>{showLargeFiat(sizeUsd, currency.code, currency.rate)}</strong>
              <span>in the pool</span>
            </span>
          )}
        </label>
      ))}
    </div>
  )
}
