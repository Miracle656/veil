'use client'

/**
 * The perps screen's top line: the chosen market, whose name opens the list of
 * them, and its numbers now.
 */
import { ChevronDown } from 'lucide-react'

import { Stat, panel } from '@/components/defi/screen'
import { Pending, Tag } from '@/components/ui/primitives'
import type { PerpsMarket } from '@/lib/perps'
import { pairOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'
import type { GuardInspection } from '@/lib/priceGuard'

import { AssetMark } from './AssetMark'
import { UP_TEXT, bpsPercent, change24hText, dollars, signTone, usd } from './ui'

export function MarketBar({
  info,
  onChoose,
  market,
  pending,
  inspection,
  guardPending,
  change,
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
}) {
  const price = market?.price ?? null
  const none = pending ? <Pending /> : '—'
  const agreed = inspection?.verdict === 'Accepted'
  // Why they give no price is the Price guard panel's to say.
  const oracles =
    inspection &&
    (agreed ? `${inspection.readings.filter((r) => r.state === 'Fresh').length} of ${inspection.readings.length} agree` : 'Paused')

  return (
    <header className={`${panel} px-4 py-3 lg:px-5 flex flex-col gap-3 xl:flex-row xl:items-center xl:gap-8`}>
      <h1 className="sr-only">{pairOf(info)} perps</h1>
      <button type="button" aria-haspopup="dialog" onClick={onChoose} className="flex items-center gap-3 -mx-2 -my-1 px-2 py-1 rounded-[12px] text-left hover:bg-surface-md transition-colors">
        <AssetMark code={info.code} size={32} />
        <span>
          <span className="flex items-center gap-2">
            <span className="text-[17px] font-semibold text-off-white">{pairOf(info)}</span>
            <ChevronDown size={16} strokeWidth={2.4} aria-hidden="true" className="text-white/55" />
            {market && (
              <span className="text-[11px] font-semibold text-gold bg-[rgba(253,218,36,0.1)] rounded-[4px] px-1.5 py-[1px]">
                {market.config.maxLeverage}x
              </span>
            )}
            <Tag tone="teal">Testnet</Tag>
          </span>
          <span className="block text-[11px] text-white/40">Perpetual, settled in USDC</span>
        </span>
        <span className="sr-only">Change market</span>
      </button>

      <div className="grid grid-cols-3 gap-x-4 gap-y-2.5 sm:grid-cols-4 md:flex md:flex-wrap md:gap-x-6 md:gap-y-2 2xl:gap-x-8">
        <Stat label="Mark price" className={price === null ? 'text-white/50' : 'text-gold font-semibold'}>
          {price !== null ? usd(price, info.digits) : market ? 'Paused' : none}
        </Stat>
        <Stat label="24h change" className={change == null ? 'text-white/50' : signTone(change)}>
          {change === undefined ? <Pending /> : change === null ? '—' : change24hText(change)}
        </Stat>
        <Stat label="Oracles" className={!inspection ? 'text-white/50' : agreed ? UP_TEXT : 'text-gold'}>
          {oracles ?? (guardPending ? <Pending /> : '—')}
        </Stat>
        <Stat label="Open interest">{market ? dollars(market.longSize + market.shortSize) : none}</Stat>
        <Stat label="Long / short">{market ? `${dollars(market.longSize)} / ${dollars(market.shortSize)}` : none}</Stat>
        <Stat label="Pool">{market ? dollars(market.pool) : none}</Stat>
        <Stat label="Holding fee">{market ? `${bpsPercent(market.config.holdBpsPerDay)} a day` : none}</Stat>
      </div>
    </header>
  )
}
