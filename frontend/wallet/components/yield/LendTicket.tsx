'use client'

/**
 * The yield screen's ticket on mainnet (components/yield/LendScreen.tsx), its
 * one block of colour: put USDC into Blend's Fixed v2.1 pool, or take it out.
 * What a person needs to know of the pool stands above the button.
 *
 * While Yield is closed on mainnet (lib/yield/openToAll.ts) nothing can be put
 * in, and the ticket says so. While a move into the pool is unfinished, nothing
 * else goes in: that is settled first, at the top of the page. Taking money out
 * is offered whatever is closed, short, or could not be read: lib/yield/move.ts
 * reads the pool again and says what stops it, if anything does. Only a wallet
 * with no passkey here cannot be offered it, and it reads that first.
 */
import { useState } from 'react'
import Link from 'next/link'

import { Row } from '@/components/defi/screen'
import { TryTestnet } from '@/components/defi/TryTestnet'
import { Pending } from '@/components/ui/primitives'
import { useFee } from '@/hooks/useYield'
import { formatApy } from '@/lib/blendReserves'
import { NO_PASSKEY_HERE, hasNoPasskeyHere, keyOnlyHereText, spendingKeyOnlyHere } from '@/lib/feePayer'
import { depositProblem, feeWords, gettingItBack, inAYear, withdrawalWords, xlmNeeded } from '@/lib/yield/lend'
import type { DepositLimits } from '@/lib/yield/open'
import { depositRefusal } from '@/lib/yield/places'
import type { SpendingFunds } from '@/lib/yield/spending'
import { choosesAmount, type HalfMove } from '@/lib/yield/unfinished'
import { formatUnits, parseUnits } from '@/lib/yield/units'
import { formatAmount, takeOutNow, type YieldVenue } from '@/lib/yield/venues'

import { heldIn, takesDeposits } from './ui'
import { PlacePick, type YieldAction } from './YieldTicket'

const ACTIONS = [
  { id: 'put', label: 'Put in' },
  { id: 'out', label: 'Withdraw' },
] as const

/** Amounts to choose with one tap. */
const QUICK = [10n, 25n, 50n].map((whole) => whole * 10_000_000n)

export function LendTicket({
  open,
  limits,
  action,
  onAction,
  venues,
  pending,
  spending,
  spendingPending,
  busy,
  owner,
  move,
  onPut,
  onOut,
}: {
  /** Whether money can be put in, in this browser (lib/yield/open.ts). */
  open: boolean
  limits: DepositLimits
  action: YieldAction
  onAction: (action: YieldAction) => void
  /** The places, with any that could not be read. */
  venues: readonly YieldVenue[]
  /** They are being read for the first time. */
  pending: boolean
  /** What the spending account holds: null when it is not on the network yet, undefined when unknown. */
  spending: SpendingFunds | null | undefined
  spendingPending: boolean
  busy: string | null
  /** The spending account to act from, or null when this device has none. */
  owner: string | null
  /** A move that is not finished, if there is one. */
  move: HalfMove | null
  onPut: (venue: YieldVenue, amount: bigint) => void
  onOut: (venue: YieldVenue) => void
}) {
  const [typed, setTyped] = useState('')
  const [fromId, setFromId] = useState<string | null>(null)
  const ready = owner !== null
  const noPasskey = ready && hasNoPasskeyHere()
  const stopped = busy !== null || !ready || noPasskey
  const none = pending ? <Pending /> : '—'

  // ── Put in ──
  const into = venues.find((venue) => !venue.takeOutOnly) ?? null
  const usdc = spending === null ? 0n : spending ? (spending.canHold ? spending.usdc : 0n) : undefined
  const amount = parseUnits(typed)
  const rate = into?.figures?.rate
  const most = usdc === undefined ? null : usdc < limits.most ? usdc : limits.most
  let problem = depositProblem(typed, usdc, limits)
  if (!pending && into && !into.figures) problem = `${into.name} could not be read just now, so nothing can be put in. Read it again in a moment.`
  else if (into && !pending && !takesDeposits(into)) problem = depositRefusal(into.status)
  // One whose amount could not be read is finished right here, by choosing it.
  if (move && into && move.to.id === into.id && !choosesAmount(move)) {
    problem = 'Your last move is not finished. Settle it first, at the top of this page.'
  }
  if (noPasskey) problem = NO_PASSKEY_HERE
  const putFee = useFee('put', into, owner, amount, open && busy === null && amount !== null && problem === null)
  const needs = xlmNeeded('put', putFee, spending)

  // ── Withdraw: what is held, and any place that did not answer, since what is there is then not known ──
  const takeable = ready && !pending ? venues.filter((venue) => venue.figures === null || heldIn(venue) > 0n) : []
  const from = takeable.find((venue) => venue.id === fromId) ?? takeable.find((venue) => heldIn(venue) > 0n) ?? takeable[0] ?? null
  const plan = from?.figures ? takeOutNow(from) : null
  const held = from ? heldIn(from) : 0n
  const outFee = useFee('out', from, owner, null, busy === null && held > 0n && (!open || action === 'out'))
  const [outHow, outShort] = withdrawalWords(spending, outFee)

  const withdraw = from && (
    <>
      {takeable.length > 1 && (
        <PlacePick
          title="Take it out of"
          name="yield-out"
          places={takeable}
          chosen={from}
          onChoose={setFromId}
          detail={(venue) => (venue.figures ? `${formatAmount(heldIn(venue))} USDC` : 'Not read')}
          allowed={() => true}
        />
      )}
      {plan ? (
        <>
          <dl className="veil-rows">
            <Row label={`Yours in ${from.name}`}>{formatAmount(held)} USDC</Row>
            <Row label="Comes out now">{plan.all ? 'All of it' : `${formatUnits(plan.amount)} USDC`}</Row>
            {!plan.all && <Row label="Stays in, earning">{formatAmount(held - plan.amount)} USDC</Row>}
            <Row label="Network fee">{feeWords(outFee, spending && !spending.canHold ? 2n : 1n)}</Row>
          </dl>
          {!plan.all && (
            <p className="veil-yield-ticket__know">
              {plan.amount > 0n
                ? 'The rest of what is in the pool is lent out just now. You can take out more as borrowers repay.'
                : 'Everything in the pool is lent out just now. You can take yours out as borrowers repay.'}
            </p>
          )}
        </>
      ) : (
        <p className="veil-yield-ticket__know">
          What you have in {from.name} could not be read just now.
          {!noPasskey &&
            ` You can still take it out: Veil reads it again first, and sends nothing if there is none. The network fee is ${feeWords(undefined)}.`}
        </p>
      )}
      <div className="veil-form__go">
        {noPasskey ? (
          <p className="veil-error">{NO_PASSKEY_HERE}</p>
        ) : (
          <>
            <p className="veil-hint">{outHow} It comes back to your spending account.</p>
            {outShort && <p className="veil-small">{outShort}</p>}
          </>
        )}
        <button type="button" onClick={() => onOut(from)} disabled={stopped} className="btn-gold">
          {busy === 'out' ? 'Withdrawing…' : !plan || plan.all ? 'Withdraw all of it' : plan.amount > 0n ? 'Withdraw what is free' : 'Try to withdraw'}
        </button>
      </div>
    </>
  )

  if (!open) {
    return (
      <section aria-label="Yield on mainnet" data-area="ticket" className="veil-form on-sand veil-yield-ticket">
        <div className="veil-yield-ticket__closed" data-tour="yield-closed" data-tour-instead="">
          <h2 className="veil-h2">Closed on mainnet for now</h2>
          <p>
            Nothing can be put in or moved here just now.{' '}
            {noPasskey
              ? !from && NO_PASSKEY_HERE
              : from
                ? 'You can still take out what you have in.'
                : 'If you have USDC in, it shows here, and you can still take it out.'}
          </p>
          <TryTestnet beside={from !== null} />
        </div>
        {withdraw}
      </section>
    )
  }

  const putting = action !== 'out'
  return (
    <section
      aria-label="Put in or withdraw"
      data-area="ticket"
      data-long={putting && typed.length > 7 ? '' : undefined}
      className="veil-form on-sand veil-yield-ticket"
    >
      <div role="radiogroup" aria-label="What to do" data-tour="yield-action" className="veil-seg">
        {ACTIONS.map(({ id, label }) => (
          <button key={id} type="button" role="radio" aria-checked={(id === 'put') === putting} onClick={() => onAction(id)}>
            {label}
          </button>
        ))}
      </div>

      {putting ? (
        <>
          <div data-tour="yield-amount">
            <div className="veil-form__line">
              <label htmlFor="yield-usdc">Amount</label>
              <span>{spendingPending ? <Pending width="2.8em" /> : usdc === undefined ? '—' : formatAmount(usdc)} to put in</span>
            </div>
            <div className="veil-form__amount">
              <input
                id="yield-usdc"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                className="veil-amount"
              />
              <span>USDC</span>
            </div>
            <div className="veil-form__picks">
              {QUICK.map((quick) => (
                <button key={String(quick)} type="button" disabled={most === null || quick > most} onClick={() => setTyped(formatUnits(quick))} className="veil-chip">
                  {formatUnits(quick)}
                </button>
              ))}
              <button type="button" disabled={!most} onClick={() => most && setTyped(formatUnits(most))} className="veil-chip">
                Max
              </button>
            </div>
          </div>
          <dl className="veil-rows">
            <Row label="Goes into">{into ? `Blend’s ${into.name}` : none}</Row>
            <Row label="Pays now">{rate !== undefined ? `${formatApy(rate)} a year, estimated` : none}</Row>
            <Row label="Earns in a year at that rate">
              {rate !== undefined && amount !== null ? `${formatAmount(inAYear(amount, rate))} USDC` : '—'}
            </Row>
            <Row label="Network fee">{feeWords(putFee)}</Row>
          </dl>
          <div className="veil-yield-ticket__know" data-tour="yield-know">
            <p>The rate changes all the time.</p>
            <p>
              Your USDC is lent out through Blend, another team’s contracts. Veil does not hold it or insure it, and it can
              be lost.
            </p>
            {gettingItBack(into?.figures).map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </div>
          <div className="veil-form__go">
            {ready && spendingKeyOnlyHere() && <p className="veil-error">{keyOnlyHereText()}</p>}
            {problem && (
              <p className="veil-error" role="alert">
                {problem}
              </p>
            )}
            {usdc === 0n && (
              <p className="veil-small">
                Your spending account has no USDC. Move some in from your wallet on{' '}
                <Link href="/dashboard" className="veil-inline">
                  Home
                </Link>
                .
              </p>
            )}
            <p className={needs.short ? 'veil-error' : 'veil-hint'}>{needs.words}</p>
            <button
              type="button"
              onClick={() => into && amount !== null && onPut(into, amount)}
              disabled={stopped || !into || !takesDeposits(into) || amount === null || problem !== null || needs.short}
              className="btn-gold"
            >
              {busy === 'put' ? 'Putting it in…' : amount !== null && problem === null ? `Put in ${formatUnits(amount)} USDC` : 'Put in USDC'}
            </button>
            <p className="veil-hint">
              {formatUnits(limits.least)} to {formatUnits(limits.most)} USDC at a time while Yield is new. One transaction,
              approved with your passkey.
            </p>
          </div>
        </>
      ) : (
        withdraw ?? <p className="veil-small">{pending ? <Pending width="100%" label="Reading what is yours" /> : 'Nothing of yours is in the pool.'}</p>
      )}
    </section>
  )
}
