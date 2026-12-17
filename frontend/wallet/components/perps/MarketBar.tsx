'use client'

/**
 * The perps screen's top line: the market's name and its numbers now.
 */
import { Stat, panel } from '@/components/defi/screen'
import { Pending, Tag, TokenIcon } from '@/components/ui/primitives'
import { formatUsdc, type PerpsMarket } from '@/lib/perps'
import type { GuardInspection, GuardVerdict } from '@/lib/priceGuard'

import { DOWN_TEXT, UP_TEXT, bpsPercent, usd } from './ui'

/** Why the guard gives no price, in the space a number has. */
const REFUSED: Record<Exclude<GuardVerdict, 'Accepted'>, string> = {
  TooFewFreshFeeds: 'Out of date',
  FeedsDisagree: 'Disagree',
  UnknownAsset: 'Not priced',
}

export function MarketBar({
  market,
  pending,
  inspection,
  guardPending,
  change,
}: {
  market: PerpsMarket | null
  /** The market is being read for the first time. */
  pending: boolean
  /** The guard's working now: null while it is read, and when it could not be. */
  inspection: GuardInspection | null
  /** The guard is being read for the first time. */
  guardPending: boolean
  /** XLM's change over the last day, in percent: undefined while it is read, null when unknown. */
  change: number | null | undefined
}) {
  const price = market?.price ?? null
  const agreed = inspection?.verdict === 'Accepted'
  const oracles =
    inspection &&
    (inspection.verdict === 'Accepted'
      ? `${inspection.readings.filter((r) => r.state === 'Fresh').length} of ${inspection.readings.length} agree`
      : REFUSED[inspection.verdict])
  const none = pending ? <Pending /> : '—'

  return (
    <header className={`${panel} px-4 py-3 lg:px-5 flex flex-col gap-3 xl:flex-row xl:items-center xl:gap-8`}>
      <div className="flex items-center gap-3 shrink-0">
        <TokenIcon code="XLM" size={32} />
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[17px] font-semibold text-off-white">XLM-USD</h1>
            {market && (
              <span className="text-[11px] font-semibold text-gold bg-[rgba(253,218,36,0.1)] rounded-[4px] px-1.5 py-[1px]">
                {market.config.maxLeverage}x
              </span>
            )}
            <Tag tone="teal">Testnet</Tag>
          </div>
          <p className="text-[11px] text-white/40">Perpetual, settled in USDC</p>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-x-4 gap-y-2.5 sm:grid-cols-4 md:flex md:flex-wrap md:gap-x-6 md:gap-y-2 2xl:gap-x-8">
        <Stat label="Mark price" className={price === null ? 'text-white/50' : 'text-gold font-semibold'}>
          {price !== null ? usd(price) : market ? 'Paused' : none}
        </Stat>
        <Stat label="24h change" className={change == null ? 'text-white/50' : change >= 0 ? UP_TEXT : DOWN_TEXT}>
          {change === undefined ? <Pending /> : change === null ? '—' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`}
        </Stat>
        <Stat label="Oracles" className={!inspection ? 'text-white/50' : agreed ? UP_TEXT : 'text-gold'}>
          {oracles ?? (guardPending ? <Pending /> : '—')}
        </Stat>
        <Stat label="Open interest">{market ? `${formatUsdc(market.longSize + market.shortSize, 2)} USDC` : none}</Stat>
        <Stat label="Long / short">
          {market ? `${formatUsdc(market.longSize, 2)} / ${formatUsdc(market.shortSize, 2)}` : none}
        </Stat>
        <Stat label="Pool">{market ? `${formatUsdc(market.pool, 2)} USDC` : none}</Stat>
        <Stat label="Holding fee">{market ? `${bpsPercent(market.config.holdBpsPerDay)} a day` : none}</Stat>
      </div>
    </header>
  )
}
