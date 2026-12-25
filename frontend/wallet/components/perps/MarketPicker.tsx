'use client'

/**
 * The perps markets to choose from, in a dialog: each one's price, its change
 * over the day, and how much its pool holds. Choosing one closes it.
 */
import { Check } from 'lucide-react'

import { Sheet } from '@/components/ui/Sheet'
import { Pending } from '@/components/ui/primitives'
import type { PerpsMarket } from '@/lib/perps'
import { PERPS_MARKETS, oracleCountWords, pairOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'

import { AssetMark } from './AssetMark'
import { change24hText, dollars, signTone, usd } from './ui'

/** What the picker shows of one market. Undefined is still being read, null could not be. */
export interface MarketFigures {
  market: PerpsMarket | null | undefined
  change: number | null | undefined
}

export function MarketPicker({
  open,
  current,
  figures,
  onPick,
  onClose,
}: {
  open: boolean
  current: PerpsMarketInfo
  figures: (market: PerpsMarketInfo) => MarketFigures
  onPick: (market: PerpsMarketInfo) => void
  onClose: () => void
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Markets"
      lead={`Each is priced by ${oracleCountWords(PERPS_MARKETS)} oracles and settled in USDC on Stellar.`}
    >
      <ul className="veil-sheet__list">
        {PERPS_MARKETS.map((info) => {
          const chosen = info.slug === current.slug
          const { market, change } = figures(info)
          const price = market?.price ?? null
          return (
            <li key={info.slug}>
              <button type="button" aria-current={chosen || undefined} onClick={() => onPick(info)}>
                <AssetMark code={info.code} size={40} />
                <span>
                  <strong>{pairOf(info)}</strong>
                  <span>{info.name}</span>
                </span>
                <span className="is-end">
                  <strong>
                    {price !== null ? usd(price, info.digits) : market === undefined ? <Pending /> : market ? 'Paused' : '—'}
                  </strong>
                  <span className={change == null ? undefined : signTone(change)}>
                    {change === undefined ? <Pending /> : change === null ? '—' : change24hText(change)}
                  </span>
                </span>
                <span className="is-end max-sm:hidden">
                  <strong>{market ? dollars(market.pool) : market === undefined ? <Pending /> : '—'}</strong>
                  <span>in the pool</span>
                </span>
                <Check size={20} strokeWidth={2.5} aria-hidden="true" className={chosen ? '' : 'invisible'} />
              </button>
            </li>
          )
        })}
      </ul>

      <p className="veil-hint">On testnet, with test money. The change is over 24 hours.</p>
    </Sheet>
  )
}
