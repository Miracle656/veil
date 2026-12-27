/**
 * What somebody has in the pools (app/pools), first on the page when they have
 * any: what each would give back now, its worth, and their share of it. One
 * that could not be read just now is as it was before, with the time of that,
 * and one that never was says so. It is never shown as nothing.
 */
import { clock, explorer } from '@/components/defi/screen'
import { formatFiat, type CurrencyCode } from '@/lib/currency'
import { shortPoolId } from '@/lib/lpPositions'
import type { PoolAccount } from '@/lib/pools/account'
import { showAmount, showShare, takeOutOutcome } from '@/lib/pools/amounts'
import { pairName, unverifiedIn, usdOf, type Pool, type PoolsRead, type Prices } from '@/lib/pools/list'

import { PoolCoins } from './PoolCoins'

function Worth({ pool, out, prices, currency }: { pool: Pool; out: { a: bigint; b: bigint }; prices: Prices; currency: { code: CurrencyCode; rate: number } }) {
  const a = usdOf(pool.a.token, out.a, prices)
  const b = usdOf(pool.b.token, out.b, prices)
  if (a !== null && b !== null) return <p className="veil-pool-mine__figure">{formatFiat(a + b, currency.code, currency.rate)}</p>
  return (
    <p className="veil-small">
      {unverifiedIn(pool).length > 0
        ? `Veil has not verified ${unverifiedIn(pool).join(' or ')}, so it shows no worth here, and nothing more can be put in.`
        : 'What it is worth could not be read just now.'}
    </p>
  )
}

export function YourPools({
  account,
  pools,
  answers,
  prices,
  currency,
  disabled,
  onOpen,
}: {
  account: PoolAccount
  pools: readonly Pool[]
  answers: PoolsRead['answers']
  prices: Prices
  currency: { code: CurrencyCode; rate: number }
  disabled: boolean
  onOpen: (id: string, action: 'put' | 'out') => void
}) {
  const mine = Object.entries(account.shares).map(([id, shares]) => ({ id, shares, pool: pools.find((pool) => pool.id === id) ?? null }))
  const read = mine.flatMap(({ id, shares, pool }) => (pool ? [{ id, shares, pool }] : []))
  const silent = mine.filter(({ pool }) => !pool)
  const unread = silent.length
  const gone = silent.filter(({ id }) => answers[id]?.status === 'not_found').length

  return (
    <section aria-label="Yours" data-area="yours" className="veil-pool-mine">
      {read.map(({ id, shares, pool }) => {
        const out = takeOutOutcome(pool, shares)
        const { at, old } = answers[id]
        return (
          <article key={id}>
            <PoolCoins pool={pool} size={72} />
            <div>
              <h2 className="veil-pool-mine__label">Yours in {pairName(pool)}</h2>
              <Worth pool={pool} out={out} prices={prices} currency={currency} />
              <p className="veil-small">
                {showAmount(out.a)} {pool.a.token.name} and {showAmount(out.b)} {pool.b.token.name} if you took it out now.{' '}
                {showShare(Number(shares) / Number(pool.totalShares))} of the pool.
              </p>
              {old && at !== undefined && (
                <p className="veil-error" role="alert">
                  This pool did not answer just now. What is shown is from {clock(at)}.
                </p>
              )}
              <div className="veil-pool-mine__go">
                <button type="button" disabled={disabled} onClick={() => onOpen(id, 'out')} aria-label={`Take out of ${pairName(pool)}`} className="veil-chip">
                  Take out
                </button>
                {unverifiedIn(pool).length === 0 && (
                  <button type="button" disabled={disabled} onClick={() => onOpen(id, 'put')} aria-label={`Put in more of ${pairName(pool)}`} className="veil-chip">
                    Put in more
                  </button>
                )}
              </div>
            </div>
          </article>
        )
      })}
      {unread > 0 && (
        <p className="veil-error" role="alert">
          You have shares in {unread === 1 ? 'a pool' : `${unread} pools`} that {gone === unread ? 'the network says it does not have' : 'could not be read just now'}, so
          what {unread === 1 ? 'it gives' : 'they give'} back is not known.
          {silent.map(({ id }) => (
            <span key={id}>
              {' '}
              <a href={explorer('liquidity-pool', id)} target="_blank" rel="noreferrer" className="veil-mono veil-inline whitespace-nowrap">
                {shortPoolId(id)}
              </a>
            </span>
          ))}
        </p>
      )}
    </section>
  )
}
