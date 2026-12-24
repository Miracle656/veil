'use client'

/**
 * A move on the yield screen (app/yield) that is not finished: where the money
 * is now, or why that is not known yet, and what is left to do. It stays until
 * that is done (lib/yield/unfinished.ts keeps it on this device).
 *
 * While the network has not confirmed one of its transactions, nothing is
 * offered but to look that one up. It can be left only once the network was
 * asked and could not say; otherwise the answer settles it.
 */
import { useId } from 'react'
import { ArrowUpRight } from 'lucide-react'

import { explorer } from '@/components/defi/screen'
import { useFee } from '@/hooks/useYield'
import { getNetworkName } from '@/lib/network'
import { feeWords, xlmNeeded } from '@/lib/yield/lend'
import type { SpendingFunds } from '@/lib/yield/spending'
import { formatUnits } from '@/lib/yield/units'
import type { HalfMove } from '@/lib/yield/unfinished'
import { formatAmount } from '@/lib/yield/venues'

import { ASSET, timedOut } from './ui'

function TxLink({ hash, which }: { hash: string; which: 'first' | 'second' }) {
  return (
    <a href={explorer('tx', hash)} target="_blank" rel="noreferrer" className="veil-link">
      See the {which} transaction <ArrowUpRight size={18} aria-hidden="true" />
    </a>
  )
}

export function HalfMoveNotice({
  move,
  owner,
  funds,
  busy,
  unanswered,
  onFinish,
  onCheck,
  onLeave,
}: {
  move: HalfMove
  owner: string | null
  /** What the spending account holds now: null when it is not on the network yet, undefined when unknown. */
  funds: SpendingFunds | null | undefined
  busy: string | null
  /** The network was asked about the transaction it did not confirm, and could not say. */
  unanswered: boolean
  onFinish: () => void
  /** Asks the network whether the transaction it did not confirm went through. */
  onCheck: () => void
  onLeave: () => void
}) {
  const heading = useId()
  const { amount, fromName, toName, first, sent } = move
  const waits = first !== null || sent !== null
  const mainnet = getNetworkName() === 'mainnet'
  const fee = useFee('put', move.to, owner, amount, mainnet && !waits && amount !== null && busy === null)
  const which = first ? 'first' : 'second'
  const what = amount === null ? 'What came out' : `${formatUnits(amount)} ${ASSET}`
  const has = funds === null ? 0n : funds ? (funds.canHold ? funds.usdc : 0n) : undefined

  if (waits) {
    return (
      <section aria-labelledby={heading} className="veil-yield-half on-coral">
        <h2 id={heading} className="veil-h3">
          {first ? 'A move is not confirmed yet' : 'A move stopped halfway'}
        </h2>
        {first ? (
          <p>
            Veil was moving {amount === null ? 'your money' : `${formatUnits(amount)} ${ASSET}`} from {fromName} to {toName}. The
            first transaction, out of {fromName}, was sent, but the network has not confirmed it here. Your money is in{' '}
            {fromName} or in your spending account.
          </p>
        ) : (
          <p>
            {what} came out of {fromName} into your spending account. The second transaction, into {toName}, was sent, but
            the network did not confirm it, so it may have gone in.
          </p>
        )}
        <p className="veil-small">
          Check it before you put anything more in{first ? ' or move anything else' : ', so it does not go in twice'}.
        </p>
        <TxLink hash={move.withdrawHash} which="first" />
        {sent && <TxLink hash={sent.hash} which="second" />}
        <div className="veil-yield-half__go">
          <button type="button" onClick={onCheck} disabled={busy !== null} className="veil-btn veil-btn--sm">
            {busy === 'check' ? 'Checking…' : `Check the ${which} transaction`}
          </button>
          {unanswered && (
            <button type="button" onClick={onLeave} disabled={busy !== null} className="veil-btn veil-btn--sm veil-btn--line">
              I have looked at it, stop asking
            </button>
          )}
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
        move.error !== '' && <p className="veil-small">What stopped it: {move.error}</p>
      )}
      {amount === null && <p className="veil-small">How much arrived could not be read, so you choose the amount to put in.</p>}
      {amount !== null && has !== undefined && has < amount && (
        <p className="veil-small">
          Your spending account holds {formatAmount(has)} {ASSET} now, less than that.
        </p>
      )}
      {mainnet && amount !== null && (
        <p className="veil-small">
          Putting it in is one transaction. Network fee: {feeWords(fee)}. {xlmNeeded('put', fee, funds).words}
        </p>
      )}
      <TxLink hash={move.withdrawHash} which="first" />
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
