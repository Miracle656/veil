'use client'

/**
 * A move on the yield screen (app/yield) that stopped halfway: where the
 * money is now, why the second transaction did not go through, and a way to
 * finish it or to leave the money in the spending account. It stays until one
 * of those is done (lib/yield/unfinished.ts keeps it on this device).
 *
 * When the second transaction was sent but the network did not confirm it,
 * the money may already be in the place it was going. Then nothing more is
 * offered to put in until that transaction is checked.
 */
import { useId } from 'react'
import { ArrowUpRight } from 'lucide-react'

import { explorer } from '@/components/defi/screen'
import { formatUnits } from '@/lib/yield/testUsdc'
import type { HalfMove } from '@/lib/yield/unfinished'
import { formatAmount } from '@/lib/yield/venues'

import { ASSET, timedOut } from './ui'

export function HalfMoveNotice({
  move,
  spendingUsdc,
  busy,
  onFinish,
  onCheck,
  onLeave,
}: {
  move: HalfMove
  /** What the spending account holds of the asset now, when known. */
  spendingUsdc: bigint | undefined
  busy: string | null
  onFinish: () => void
  /** Asks the network whether the second transaction, sent without its confirmation, went through. */
  onCheck: () => void
  onLeave: () => void
}) {
  const heading = useId()
  const { amount, fromName, toName, sent } = move
  const what = amount === null ? 'What came out' : `${formatUnits(amount)} ${ASSET}`

  if (sent) {
    return (
      <section aria-labelledby={heading} className="veil-yield-half on-coral">
        <h2 id={heading} className="veil-h3">
          A move stopped halfway
        </h2>
        <p>
          {what} came out of {fromName} into your spending account. The second transaction, into {toName}, was sent, but
          the network did not confirm it, so it may have gone in.
        </p>
        <p className="veil-small">Check it before you put anything more in, so it does not go in twice.</p>
        <a href={explorer('tx', move.withdrawHash)} target="_blank" rel="noreferrer" className="veil-link">
          See the first transaction <ArrowUpRight size={18} aria-hidden="true" />
        </a>
        <a href={explorer('tx', sent.hash)} target="_blank" rel="noreferrer" className="veil-link">
          See the second transaction <ArrowUpRight size={18} aria-hidden="true" />
        </a>
        <div className="veil-yield-half__go">
          <button type="button" onClick={onCheck} disabled={busy !== null} className="veil-btn veil-btn--sm">
            {busy === 'check' ? 'Checking…' : 'Check the second transaction'}
          </button>
          <button type="button" onClick={onLeave} disabled={busy !== null} className="veil-btn veil-btn--sm veil-btn--line">
            Leave it as it is
          </button>
        </div>
      </section>
    )
  }

  return (
    <section aria-labelledby={heading} className="veil-yield-half on-coral">
      <h2 id={heading} className="veil-h3">
        A move stopped halfway
      </h2>
      <p>
        {what} came out of {fromName} and is in your spending account. It did not go into {toName}.
      </p>
      {timedOut(move.error) ? (
        <p className="veil-small">
          The second transaction was not confirmed in time, so it may still have gone through. Read the places again
          before you finish it.
        </p>
      ) : (
        <p className="veil-small">What stopped it: {move.error}</p>
      )}
      {amount === null && <p className="veil-small">How much arrived could not be read, so you choose the amount to put in.</p>}
      {amount !== null && spendingUsdc !== undefined && spendingUsdc < amount && (
        <p className="veil-small">
          Your spending account holds {formatAmount(spendingUsdc)} {ASSET} now, less than that.
        </p>
      )}
      <a href={explorer('tx', move.withdrawHash)} target="_blank" rel="noreferrer" className="veil-link">
        See the first transaction <ArrowUpRight size={18} aria-hidden="true" />
      </a>
      <div className="veil-yield-half__go">
        <button type="button" onClick={onFinish} disabled={busy !== null} className="veil-btn veil-btn--sm">
          {busy === 'finish' ? 'Putting it in…' : amount === null ? `Choose how much to put into ${toName}` : `Put it into ${toName}`}
        </button>
        <button type="button" onClick={onLeave} disabled={busy !== null} className="veil-btn veil-btn--sm veil-btn--line">
          Leave it in the spending account
        </button>
      </div>
    </section>
  )
}
