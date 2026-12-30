'use client'

/**
 * The yield screen's ticket on testnet (app/yield; mainnet's is LendTicket.tsx),
 * its one block of colour: put test
 * USDC into a place, move all of it from one place to another, or withdraw all
 * of it. Getting test USDC with the spending account's test XLM is a step of
 * putting in, opened from it. Each asks for the passkey once. A move is two
 * transactions, and says so.
 */
import { useId, useState } from 'react'

import { Row } from '@/components/defi/screen'
import { Pending } from '@/components/ui/primitives'
import { isPending, type Read } from '@/hooks/useReads'
import { formatApy } from '@/lib/blendReserves'
import { NO_PASSKEY_HERE, hasNoPasskeyHere } from '@/lib/feePayer'
import type { SpendingFunds } from '@/lib/yield/spending'
import { formatUnits, minimumOut, parseUnits } from '@/lib/yield/testUsdc'
import { formatAmount, type YieldVenue } from '@/lib/yield/venues'

import { ASSET, canPayOut, heldIn, takesDeposits } from './ui'

export type YieldAction = 'get' | 'put' | 'move' | 'out'

/** The three choices. Getting test USDC is a step of putting in, so "Put in" stays chosen through it. */
const ACTIONS: readonly { id: YieldAction; label: string }[] = [
  { id: 'put', label: 'Put in' },
  { id: 'move', label: 'Move' },
  { id: 'out', label: 'Withdraw' },
]

const SHARES = [25, 50, 75, 100] as const
/** A cent of the asset, in its smallest units. */
const CENT = 100_000n

/** The place with `id` if `ok` allows it, else the first that `ok` allows, else none. */
function pick(id: string | null, places: readonly YieldVenue[], ok: (venue: YieldVenue) => boolean): YieldVenue | null {
  return places.find((venue) => venue.id === id && ok(venue)) ?? places.find(ok) ?? null
}

const holds = (venue: YieldVenue) => heldIn(venue) > 0n

/** What the vault does with money put in while none of its money is in its strategy. */
function idleWords(venue: YieldVenue | null): string {
  if (venue?.kind !== 'vault' || !venue.figures || venue.figures.lentOut > 0) return ''
  return ' None of the vault’s money is in its strategy now, so what goes in stays idle in the vault and earns nothing while that lasts.'
}

/** A place's rate, in words for a choice. */
const rateWords = (venue: YieldVenue) => (venue.figures ? `${formatApy(venue.figures.rate)} a year, estimated` : 'Not read')

/** "A", "A and B", "A, B and C". */
function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** One choice of place, as radio buttons under a name. */
export function PlacePick({
  title,
  name,
  places,
  chosen,
  onChoose,
  detail,
  allowed,
}: {
  title: string
  name: string
  places: readonly YieldVenue[]
  chosen: YieldVenue | null
  onChoose: (id: string) => void
  detail: (venue: YieldVenue) => string
  allowed: (venue: YieldVenue) => boolean
}) {
  const heading = useId()
  return (
    <div>
      <p id={heading} className="veil-form__line">
        {title}
      </p>
      <div role="radiogroup" aria-labelledby={heading} className="veil-options">
        {places.map((venue) => (
          <label key={venue.id} className="veil-option">
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={chosen?.id === venue.id}
              disabled={!allowed(venue)}
              onChange={() => onChoose(venue.id)}
            />
            <strong>{venue.name}</strong> <span>{detail(venue)}</span>
          </label>
        ))}
      </div>
    </div>
  )
}

export function YieldTicket({
  area,
  action,
  onAction,
  venues,
  pending,
  failed = false,
  putTo,
  onPutTo,
  spending,
  spendingPending,
  xlmText,
  onXlmText,
  quote,
  busy,
  ready,
  onGet,
  onPut,
  onMove,
  onOut,
}: {
  /** Where the page's grid puts it. */
  area?: string
  action: YieldAction
  onAction: (action: YieldAction) => void
  /** The places, by rate, highest first, then any not read. */
  venues: readonly YieldVenue[]
  /** The places are being read for the first time. */
  pending: boolean
  /** The places could not be read at all, so `venues` is empty for want of an answer. */
  failed?: boolean
  /** The place chosen to put money into, by contract; null for the highest rate that takes deposits. */
  putTo: string | null
  onPutTo: (id: string) => void
  /** What the spending account holds: null when it is not on the network yet, undefined when unknown. */
  spending: SpendingFunds | null | undefined
  /** That is being read for the first time. */
  spendingPending: boolean
  /** Test XLM to swap, as typed. */
  xlmText: string
  onXlmText: (text: string) => void
  /** Soroswap's quote for it, in the asset's smallest units. */
  quote: Read<bigint | null> | undefined
  /** What is being sent, if anything: the action's id while it is. */
  busy: string | null
  /** There is a spending account to act from. */
  ready: boolean
  /** Swaps `xlmIn` for no less than `atLeast`, the least shown, in the asset's smallest units. */
  onGet: (xlmIn: bigint, atLeast: bigint) => void
  onPut: (venue: YieldVenue, amount: bigint) => void
  onMove: (from: YieldVenue, to: YieldVenue) => void
  onOut: (venue: YieldVenue) => void
}) {
  const [usdcText, setUsdcText] = useState('')
  const [fromId, setFromId] = useState<string | null>(null)
  const [toId, setToId] = useState<string | null>(null)

  const funds: SpendingFunds | undefined = spending === null ? { canHold: false, usdc: 0n, xlm: 0n } : spending
  const usdc = funds ? (funds.canHold ? funds.usdc : 0n) : undefined
  const free = (venue: YieldVenue) => formatAmount(venue.figures?.free ?? 0n)
  const none = pending ? <Pending /> : '—'

  // Where money can go: a place only to take it out of is no choice here, so it is not shown as one.
  const targets = venues.filter((venue) => !venue.takeOutOnly)
  // Places that did not answer are never taken as empty, or as closed to deposits.
  const isUnread = (venue: YieldVenue) => venue.figures === null
  const unread = venues.filter(isUnread)
  const unreadTargets = targets.filter(isUnread)
  const noneRead = !pending && (failed || (venues.length > 0 && unread.length === venues.length))
  const couldNotRead = (missed: readonly YieldVenue[]) => `${listOf(missed.map((venue) => venue.name))} could not be read just now`

  // ── Get test USDC ──
  const xlmIn = parseUnits(xlmText)
  const quoted = quote?.error === undefined ? quote?.value : undefined
  // The least the swap may pay, as shown: lib/yield/testUsdc.ts never takes less.
  const atLeast = quoted ? minimumOut(quoted) : null
  let getProblem: string | null = null
  if (xlmText.trim() !== '' && xlmIn === null) getProblem = 'Enter an amount of test XLM, with up to 7 decimals.'
  else if (funds && xlmIn !== null && xlmIn > funds.xlm) {
    getProblem = `Your spending account has ${formatAmount(funds.xlm)} test XLM free.`
  }

  // ── Put in ──
  const putPlace = pick(putTo, targets, takesDeposits)
  const amount = parseUnits(usdcText)
  let putProblem: string | null = null
  if (noneRead) putProblem = 'The places could not be read just now, so none can be chosen. Read them again in a moment.'
  else if (!pending && !putPlace) {
    putProblem = unreadTargets.length > 0
      ? `None of the places read takes deposits right now. ${couldNotRead(unreadTargets)}.`
      : 'None of these places takes deposits right now.'
  } else if (usdcText.trim() !== '' && amount === null) putProblem = 'Enter an amount, with up to 7 decimals.'
  else if (usdc !== undefined && amount !== null && amount > usdc) {
    putProblem = `Your spending account holds ${formatAmount(usdc)} ${ASSET}.`
  }
  const onShare = (share: number) => {
    if (!usdc) return
    const part = (usdc * BigInt(share)) / 100n
    // Less than all of it is rounded down to the cent; all of it is all of it.
    setUsdcText(formatUnits(share === 100 ? part : (part / CENT) * CENT))
  }

  // ── Move, and withdraw ──
  const held = venues.filter(holds)
  const from = pick(fromId, venues, holds)
  const to = from ? pick(toId, targets, (venue) => venue.id !== from.id && takesDeposits(venue)) : null
  const fromHeld = from ? heldIn(from) : 0n
  const shortOf = (venue: YieldVenue) =>
    `${venue.name} has ${free(venue)} free to pay out now, less than your ${formatAmount(heldIn(venue))}.`
  let moveProblem: string | null = null
  if (from && !to) {
    moveProblem = unreadTargets.length > 0
      ? `No other place read takes deposits right now. ${couldNotRead(unreadTargets)}.`
      : 'No other place takes deposits right now.'
  } else if (from && !canPayOut(from)) moveProblem = `${shortOf(from)} A move takes all of it out, so it would fail now.`
  const outProblem = from && !canPayOut(from) ? `${shortOf(from)} All of it cannot come out now.` : null
  // What is in a place that did not answer is not known, so it is never said to be nothing.
  let heldWords: string | null = null
  if (noneRead) heldWords = 'The places could not be read just now, so what you have in them is not known. Read them again in a moment.'
  else if (!pending && held.length === 0) {
    heldWords = unread.length > 0
      ? `Nothing of yours is in the places read. ${couldNotRead(unread)}, so what you have there is not known.`
      : 'Nothing of yours is in any of these places yet. Put some in first.'
  }
  const nothingHeld = heldWords !== null

  const noPasskey = ready && hasNoPasskeyHere()
  const choosing = busy !== null || !ready || noPasskey

  return (
    <section
      aria-label="Put in, move or withdraw"
      data-area={area}
      data-long={action === 'put' && usdcText.length > 7 ? '' : undefined}
      className="veil-form on-sand veil-yield-ticket"
    >
      <div role="radiogroup" aria-label="What to do" data-tour="yield-action" className="veil-seg">
        {ACTIONS.map((a) => (
          <button
            key={a.id}
            type="button"
            role="radio"
            aria-checked={action === a.id || (a.id === 'put' && action === 'get')}
            onClick={() => onAction(a.id)}
          >
            {a.label}
          </button>
        ))}
      </div>

      {noPasskey && <p className="veil-error">{NO_PASSKEY_HERE}</p>}

      {action === 'get' && (
        <>
          <div className="veil-yield-ticket__step">
            <p>Get {ASSET}</p>
            <button type="button" onClick={() => onAction('put')} className="veil-inline">
              Back to putting in
            </button>
          </div>
          <div>
            <div className="veil-form__line">
              <label htmlFor="yield-xlm">Test XLM to swap</label>
              <span>
                {spendingPending ? <Pending width="2.8em" /> : funds ? formatAmount(funds.xlm) : '—'} free
              </span>
            </div>
            <div className="veil-form__amount">
              <input
                id="yield-xlm"
                inputMode="decimal"
                autoComplete="off"
                value={xlmText}
                onChange={(e) => onXlmText(e.target.value)}
                className="veil-amount"
              />
              <span>XLM</span>
            </div>
          </div>
          <dl className="veil-rows">
            <Row label="Soroswap quotes">
              {xlmIn === null ? '—' : isPending(quote) ? <Pending /> : quoted ? `${formatAmount(quoted)} ${ASSET}` : 'no quote now'}
            </Row>
            <Row label="No less than">{atLeast !== null ? `${formatAmount(atLeast)} ${ASSET}` : '—'}</Row>
          </dl>
          <div className="veil-form__go">
            {getProblem && (
              <p className="veil-error" role="alert">
                {getProblem}
              </p>
            )}
            <button
              type="button"
              onClick={() => xlmIn !== null && atLeast !== null && onGet(xlmIn, atLeast)}
              disabled={choosing || xlmIn === null || atLeast === null || getProblem !== null}
              className="btn-gold"
            >
              {busy === 'get' ? 'Swapping…' : `Get ${ASSET}`}
            </button>
            <p className="veil-hint">
              {funds && !funds.canHold
                ? `The first time, it also lets your spending account hold ${ASSET}, which locks 0.5 test XLM. `
                : ''}
              One passkey approval. If the rate falls below the least shown before it runs, nothing is swapped.
            </p>
          </div>
        </>
      )}

      {action === 'put' && (
        <>
          <PlacePick
            title="Put it into"
            name="yield-put"
            places={targets}
            chosen={putPlace}
            onChoose={onPutTo}
            detail={rateWords}
            allowed={takesDeposits}
          />
          <div data-tour="yield-amount">
            <div className="veil-form__line">
              <label htmlFor="yield-usdc">Amount</label>
              <span>
                {spendingPending ? <Pending width="2.8em" /> : usdc === undefined ? '—' : formatAmount(usdc)} to put in
                {usdc !== undefined && usdc > 0n && (
                  <>
                    {' · '}
                    <button type="button" onClick={() => onAction('get')} disabled={busy !== null} className="veil-inline">
                      Get more
                    </button>
                  </>
                )}
              </span>
            </div>
            <div className="veil-form__amount">
              <input
                id="yield-usdc"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={usdcText}
                onChange={(e) => setUsdcText(e.target.value)}
                className="veil-amount"
              />
              <span>test USDC</span>
            </div>
            <div className="veil-form__picks">
              {SHARES.map((share) => (
                <button key={share} type="button" disabled={!usdc} onClick={() => onShare(share)} className="veil-chip">
                  {share === 100 ? 'Max' : `${share}%`}
                </button>
              ))}
            </div>
          </div>
          <dl className="veil-rows">
            <Row label="Rate there now">{putPlace?.figures ? `${formatApy(putPlace.figures.rate)} a year, estimated` : none}</Row>
            <Row label="Yours there now">{putPlace?.figures ? formatAmount(heldIn(putPlace)) : none}</Row>
          </dl>
          <div className="veil-form__go">
            {putProblem && (
              <p className="veil-error" role="alert">
                {putProblem}
              </p>
            )}
            {usdc === 0n && (
              <button type="button" onClick={() => onAction('get')} disabled={busy !== null} className="btn-ghost">
                Get {ASSET} first
              </button>
            )}
            <button
              type="button"
              onClick={() => putPlace && amount !== null && onPut(putPlace, amount)}
              disabled={choosing || !putPlace || amount === null || putProblem !== null}
              className="btn-gold"
            >
              {busy === 'put' ? 'Putting it in…' : putPlace ? `Put into ${putPlace.name}` : 'Put in'}
            </button>
            <p className="veil-hint">One transaction, approved with your passkey.{idleWords(putPlace)}</p>
          </div>
        </>
      )}

      {(action === 'move' || action === 'out') && heldWords !== null && <p className="veil-small">{heldWords}</p>}

      {action === 'move' && !nothingHeld && (
        <>
          <PlacePick
            title="From"
            name="yield-from"
            places={held}
            chosen={from}
            onChoose={setFromId}
            detail={(venue) => `${formatAmount(heldIn(venue))} yours`}
            allowed={() => true}
          />
          <PlacePick
            title="To"
            name="yield-to"
            places={targets.filter((venue) => venue.id !== from?.id)}
            chosen={to}
            onChoose={setToId}
            detail={rateWords}
            allowed={takesDeposits}
          />
          <dl className="veil-rows">
            <Row label="Moves">{from ? `All of it: ${formatAmount(fromHeld)}` : none}</Row>
            <Row label="Free there now">{from ? free(from) : none}</Row>
            <Row label="Rates, estimated">
              {from?.figures && to?.figures ? `${formatApy(from.figures.rate)} to ${formatApy(to.figures.rate)}` : none}
            </Row>
          </dl>
          <div className="veil-form__go">
            {moveProblem && (
              <p className="veil-error" role="alert">
                {moveProblem}
              </p>
            )}
            <button
              type="button"
              onClick={() => from && to && onMove(from, to)}
              disabled={choosing || !from || !to || moveProblem !== null}
              className="btn-gold"
            >
              {busy === 'move' ? 'Moving…' : from && to ? `Move ${formatAmount(fromHeld)} to ${to.name}` : 'Move'}
            </button>
            <p className="veil-hint">
              {from && to
                ? `Two transactions: all of it out of ${from.name} into your spending account, then into ${to.name}. `
                : 'Two transactions: out of one place into your spending account, then into the other. '}
              Your passkey approves once, before the first.{idleWords(to)}
            </p>
          </div>
        </>
      )}

      {action === 'out' && !nothingHeld && (
        <>
          <PlacePick
            title="From"
            name="yield-out"
            places={held}
            chosen={from}
            onChoose={setFromId}
            detail={(venue) => `${formatAmount(heldIn(venue))} yours`}
            allowed={() => true}
          />
          <dl className="veil-rows">
            <Row label="Comes back">{from ? `All of it: ${formatAmount(fromHeld)}` : none}</Row>
            <Row label="Free there now">{from ? free(from) : none}</Row>
          </dl>
          <div className="veil-form__go">
            {outProblem && (
              <p className="veil-error" role="alert">
                {outProblem}
              </p>
            )}
            <button
              type="button"
              onClick={() => from && onOut(from)}
              disabled={choosing || !from || outProblem !== null}
              className="btn-gold"
            >
              {busy === 'out' ? 'Withdrawing…' : from ? `Withdraw all from ${from.name}` : 'Withdraw'}
            </button>
            <p className="veil-hint">One transaction, approved with your passkey. It comes back to your spending account.</p>
          </div>
        </>
      )}
    </section>
  )
}
