'use client'

/**
 * Where the perps market's price comes from: what each of the price guard's
 * oracles says now, and whether they agree. A perps exchange shows its order
 * book here; this market trades against a pool at the guard's price.
 */
import { PendingRows } from '@/components/ui/primitives'
import { toleranceOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'
import type { GuardInspection, ReadingState } from '@/lib/priceGuard'

import { ago, listed, usd } from './ui'

const TONE: Record<ReadingState, string> = { Fresh: 'up', Outlier: 'down', Stale: 'off', Missing: 'down' }

const VERDICT_TEXT = {
  Accepted: null,
  TooFewFreshFeeds: 'Too few oracles are up to date, so nothing trades until they are.',
  FeedsDisagree: 'The oracles disagree, so nothing trades until they agree again.',
  UnknownAsset: 'The guard does not price this asset.',
} as const

export function GuardPanel({
  info,
  inspection,
  failed,
  refused = false,
}: {
  info: PerpsMarketInfo
  inspection: GuardInspection | null
  failed: boolean
  /** The market's contract is not the one Veil lists, so the guard prices nothing here. */
  refused?: boolean
}) {
  const agreed = inspection?.verdict === 'Accepted'
  const tolerance = toleranceOf(info)
  const price = (value: bigint) => usd(value, info.digits)

  return (
    <section aria-label="Price guard" className="veil-perps-part">
      <header>
        <h2 className="veil-h3">Price guard</h2>
        {(inspection || failed) && !refused && (
          <span className="veil-state" data-tone={!inspection ? 'off' : agreed ? 'up' : 'down'}>
            {!inspection ? 'Unread' : agreed ? 'Agreed' : 'Paused'}
          </span>
        )}
      </header>

      {refused ? (
        <p className="veil-small">Not used here: this market’s contract does not match Veil’s list.</p>
      ) : inspection ? (
        <>
          <dl className="veil-rows">
            {inspection.readings.map((r) => (
              <div key={r.source}>
                <dt className="veil-state" data-tone={TONE[r.state]}>{r.source}</dt>
                <dd>
                  {r.price !== null ? price(r.price) : '—'}
                  <span className={r.state === 'Fresh' ? undefined : 'text-down'}>
                    {r.state === 'Fresh' && r.time !== null ? ago(r.time) : r.state}
                  </span>
                </dd>
              </div>
            ))}
            <div>
              <dt className="text-fg">Median, used for every trade</dt>
              <dd>{inspection.price !== null ? price(inspection.price) : 'None'}</dd>
            </div>
          </dl>
          {VERDICT_TEXT[inspection.verdict] && (
            <p className="veil-error" role="status">
              {VERDICT_TEXT[inspection.verdict]}
            </p>
          )}
        </>
      ) : failed ? (
        <p className="veil-small">The guard could not be read just now.</p>
      ) : (
        <PendingRows count={info.sources.length} className="is-dense is-single" />
      )}

      <p className="veil-hint">
        {listed(info.sources)}, read on chain. Nothing opens, closes or is liquidated unless at least two are up to date and
        agree within {tolerance}.
      </p>
    </section>
  )
}
