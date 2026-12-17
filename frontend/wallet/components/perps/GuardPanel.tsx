'use client'

/**
 * Where the perps market's price comes from: what each of the price guard's
 * oracles says now, and whether they agree. A perps exchange shows its order
 * book here; this market trades against a pool at the guard's price.
 */
import { panel, tabularNums } from '@/components/defi/screen'
import { PendingRows, Tag } from '@/components/ui/primitives'
import { TESTNET_XLM_SOURCES, TESTNET_XLM_TOLERANCE_BPS, type GuardInspection, type ReadingState } from '@/lib/priceGuard'

import { ago, usd } from './ui'

const DOT: Record<ReadingState, string> = {
  Fresh: 'bg-teal',
  Outlier: 'bg-gold',
  Stale: 'bg-white/30',
  Missing: 'bg-[#E5484D]',
}

const VERDICT_TEXT = {
  Accepted: null,
  TooFewFreshFeeds: 'Too few oracles are up to date, so nothing trades until they are.',
  FeedsDisagree: 'The oracles disagree, so nothing trades until they agree again.',
  UnknownAsset: 'The guard does not price this asset.',
} as const

export function GuardPanel({ inspection, failed }: { inspection: GuardInspection | null; failed: boolean }) {
  const agreed = inspection?.verdict === 'Accepted'
  const tolerance = `${(TESTNET_XLM_TOLERANCE_BPS / 100).toFixed(1)}%`

  return (
    <section aria-label="Price guard" className={`${panel} p-4`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[13px] font-semibold text-off-white">Price guard</h2>
        {(inspection || failed) && <Tag tone={agreed ? 'teal' : 'dim'}>{!inspection ? 'Unread' : agreed ? 'Agreed' : 'Paused'}</Tag>}
      </div>

      {inspection ? (
        <div className="mt-3">
          {inspection.readings.map((r) => (
            <div key={r.source} className="grid grid-cols-[1fr_auto_64px] items-baseline gap-3 py-[5px] text-[12px]">
              <span className="flex items-center gap-2 text-white/70">
                <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${DOT[r.state]}`} />
                {r.source}
              </span>
              <span className={`text-off-white ${tabularNums}`}>{r.price !== null ? usd(r.price) : '—'}</span>
              <span className={`text-right ${tabularNums} ${r.state === 'Fresh' ? 'text-white/40' : 'text-gold'}`}>
                {r.state === 'Fresh' && r.time !== null ? ago(r.time) : r.state}
              </span>
            </div>
          ))}
          <div className="mt-2 pt-2 border-t border-border-dim flex justify-between text-[12px]">
            <span className="text-white/45">Median, used for every trade</span>
            <span className={`text-gold font-semibold ${tabularNums}`}>{inspection.price !== null ? usd(inspection.price) : 'None'}</span>
          </div>
          {VERDICT_TEXT[inspection.verdict] && (
            <p className="mt-2 text-[12px] text-gold" role="status">
              {VERDICT_TEXT[inspection.verdict]}
            </p>
          )}
        </div>
      ) : failed ? (
        <p className="mt-3 text-[12px] text-white/45">The guard could not be read just now.</p>
      ) : (
        <div className="mt-1">
          <PendingRows count={TESTNET_XLM_SOURCES.length} className="is-dense is-single" />
        </div>
      )}

      <p className="mt-3 text-[11px] leading-relaxed text-white/40">
        Reflector, RedStone and Chainlink, read on chain. When fewer than two are up to date, or they are more than {tolerance}{' '}
        apart, nothing opens, closes or is liquidated.
      </p>
    </section>
  )
}
