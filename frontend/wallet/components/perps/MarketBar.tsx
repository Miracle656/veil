'use client'

/**
 * The top of the perps screen: the chosen market, whose name opens the list of
 * them, its price, and its other numbers in a line below.
 */
import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

import { Stat } from '@/components/defi/screen'
import { Pending } from '@/components/ui/primitives'
import type { PerpsMarket } from '@/lib/perps'
import { pairOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'
import type { GuardInspection } from '@/lib/priceGuard'

import { AssetMark } from './AssetMark'
import { bpsPercent, change24hText, dollars, signTone, usd } from './ui'

export function MarketBar({
  info,
  onChoose,
  market,
  pending,
  inspection,
  guardPending,
  change,
  around,
}: {
  info: PerpsMarketInfo
  /** Opens the list of markets. */
  onChoose: () => void
  market: PerpsMarket | null
  /** The market is being read for the first time. */
  pending: boolean
  /** The guard's working now: null while it is read, and when it could not be. */
  inspection: GuardInspection | null
  /** The guard is being read for the first time. */
  guardPending: boolean
  /** The asset's change over the last day, in percent: undefined while it is read, null when unknown. */
  change: number | null | undefined
  /** The button that starts the page's tour. */
  around?: ReactNode
}) {
  const price = market?.price ?? null
  const none = pending ? <Pending /> : '—'
  const agreed = inspection?.verdict === 'Accepted'
  // Why they give no price is the Price guard panel's to say.
  const oracles =
    inspection &&
    (agreed ? `${inspection.readings.filter((r) => r.state === 'Fresh').length} of ${inspection.readings.length} agree` : 'Paused')

  return (
    <header className="veil-marketbar">
      <div className="veil-marketbar__top">
        <h1 className="veil-title">
          <button type="button" aria-haspopup="dialog" onClick={onChoose}>
            <AssetMark code={info.code} size={48} />
            <span>{pairOf(info)}</span>
            <ChevronDown size={26} strokeWidth={2.25} aria-hidden="true" />
            <span className="sr-only">Change market</span>
          </button>
        </h1>
        <p className="veil-marketbar__price">
          <span className="veil-title">{price !== null ? usd(price, info.digits) : market ? 'Paused' : none}</span>
          <span className={change == null ? undefined : signTone(change)}>
            {change === undefined ? <Pending /> : change === null ? 'Day’s change unknown' : `${change24hText(change)} in 24 hours`}
          </span>
        </p>
      </div>
      {around}
      <dl className="veil-stats">
        <Stat label="Oracles" className={inspection && !agreed ? 'text-down' : ''}>
          {oracles ?? (guardPending ? <Pending /> : '—')}
        </Stat>
        <Stat label="Open interest">{market ? dollars(market.longSize + market.shortSize) : none}</Stat>
        <Stat label="Long / short">{market ? `${dollars(market.longSize)} / ${dollars(market.shortSize)}` : none}</Stat>
        <Stat label="Pool">{market ? dollars(market.pool) : none}</Stat>
        <Stat label="Holding fee">{market ? `${bpsPercent(market.config.holdBpsPerDay)} a day` : none}</Stat>
        <Stat label="Leverage">{market ? `Up to ${market.config.maxLeverage}x` : none}</Stat>
      </dl>
    </header>
  )
}
