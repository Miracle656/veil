'use client'

/**
 * The perps screen's top line: the market's name and its numbers now.
 */
import { Tag } from '@/components/ui/primitives'
import { formatUsdc, type PerpsMarket } from '@/lib/perps'
import type { GuardInspection } from '@/lib/priceGuard'

import { DOWN_TEXT, Stat, UP_TEXT, bpsPercent, panel, usd } from './ui'

export function MarketBar({
  market,
  inspection,
  change,
}: {
  market: PerpsMarket | null
  inspection: GuardInspection | null
  /** XLM's change over the last day, in percent, or null when unknown. */
  change: number | null
}) {
  const price = market?.price ?? null
  const fresh = inspection?.readings.filter((r) => r.state === 'Fresh').length ?? 0
  const agreed = inspection ? inspection.verdict === 'Accepted' : price !== null

  return (
    <header className={`${panel} px-4 py-3 lg:px-5 flex flex-col gap-3 xl:flex-row xl:items-center xl:gap-8`}>
      <div className="flex items-center gap-3 shrink-0">
        {/* eslint-disable-next-line @next/next/no-img-element -- a 28px static icon */}
        <img src="/tokens/xlm.png" alt="" width={28} height={28} className="rounded-full" />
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
          {price !== null ? usd(price) : market ? 'Paused' : '…'}
        </Stat>
        <Stat label="24h change" className={change === null ? 'text-white/50' : change >= 0 ? UP_TEXT : DOWN_TEXT}>
          {change === null ? '—' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`}
        </Stat>
        <Stat label="Oracles" className={agreed ? UP_TEXT : 'text-gold'}>
          {inspection ? (agreed ? `${fresh} of ${inspection.readings.length} agree` : 'Disagree') : '…'}
        </Stat>
        <Stat label="Open interest">{market ? `${formatUsdc(market.longSize + market.shortSize, 2)} USDC` : '…'}</Stat>
        <Stat label="Long / short">
          {market ? `${formatUsdc(market.longSize, 2)} / ${formatUsdc(market.shortSize, 2)}` : '…'}
        </Stat>
        <Stat label="Pool">{market ? `${formatUsdc(market.pool, 2)} USDC` : '…'}</Stat>
        <Stat label="Holding fee">{market ? `${bpsPercent(market.config.holdBpsPerDay)} a day` : '…'}</Stat>
      </div>
    </header>
  )
}
