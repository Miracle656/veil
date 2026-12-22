'use client'

/**
 * The yield screen on mainnet (app/yield): one place to lend Circle's USDC,
 * Blend's Fixed v2.1 pool, and, for whoever still has money in Blend's older
 * Fixed V2 pool, one line and one button to move it. It is not a comparison.
 * The ticket (LendTicket.tsx) is the one block of colour.
 */
import type { ReactNode } from 'react'

import { Row } from '@/components/defi/screen'
import { Pending } from '@/components/ui/primitives'
import { isPending, type Read } from '@/hooks/useReads'
import { formatApy } from '@/lib/blendReserves'
import type { PlaceLabel } from '@/lib/yield/labels'
import { inAYear, oneMove } from '@/lib/yield/lend'
import { depositLimits } from '@/lib/yield/open'
import { placesOn } from '@/lib/yield/places'
import type { SpendingFunds } from '@/lib/yield/spending'
import { formatUnits } from '@/lib/yield/units'
import { formatAmount, rateNote, type YieldGroup, type YieldVenue } from '@/lib/yield/venues'

import type { ShownLabel } from './LabelSheet'
import { LendTicket } from './LendTicket'
import { PlaceList } from './PlaceList'
import { Plant } from './Plant'
import { heldIn, plantStage, rateOnHeld, takesDeposits } from './ui'
import type { YieldAction } from './YieldTicket'

/** The network's places when none answered: each as unread, so money in one can still be taken out. */
function unreadPlaces(): YieldVenue[] {
  const { asset, places } = placesOn()
  return places.map(({ kind, id, name, takeOutOnly }) => ({
    kind,
    id,
    asset: asset.contract,
    name,
    figures: null,
    unread: `Blend’s ${name} pool did not answer.`,
    status: null,
    vault: null,
    takeOutOnly,
  }))
}

/** Money left in the older pool: what it pays there, what it would earn in Fixed v2.1, and the move. */
function OldPool({ from, to, open, stopped, moving, onMove }: {
  from: YieldVenue
  to: YieldVenue | null
  open: boolean
  /** Something is being sent, or there is nothing to send with. */
  stopped: boolean
  moving: boolean
  onMove: (from: YieldVenue, to: YieldVenue, amount: bigint | null) => void
}) {
  const limits = depositLimits()
  const held = heldIn(from)
  if (!from.figures || !limits) return null
  const move = oneMove(held, from.figures.free, limits)
  const gain = to?.figures ? inAYear(held, to.figures.rate) - inAYear(held, from.figures.rate) : 0n
  const canMove = open && to !== null && takesDeposits(to) && move !== null
  return (
    <section aria-label={`Your money in ${from.name}`} className="veil-yield-old">
      <div>
        <p className="veil-h3">
          {formatAmount(held)} USDC is in {from.name}, an older pool that pays {formatApy(from.figures.rate)} a year now.
          {canMove && gain > 0n ? ` In ${to.name} it would earn about ${formatAmount(gain)} USDC more in a year, at today’s rate.` : ''}
        </p>
        <p className="veil-small">
          {canMove
            ? `Two transactions, approved with your passkey once.${move.all ? '' : ` ${formatUnits(limits.most)} USDC at a time while Yield is new.`} It is still lent through Blend, and can still be lost.`
            : open
              ? 'It cannot be moved just now. You can withdraw it.'
              : 'You can withdraw it now, and move it once Yield opens on mainnet.'}
        </p>
      </div>
      {canMove && (
        <button type="button" onClick={() => onMove(from, to, move.all ? null : move.amount)} disabled={stopped} className="veil-btn">
          {moving ? 'Moving…' : `Move ${move.all ? 'it' : `${formatUnits(move.amount)} USDC`} to ${to.name}`}
        </button>
      )}
    </section>
  )
}

export function LendScreen({
  open,
  group,
  labels,
  onLabel,
  funds,
  fundsPending,
  owner,
  account,
  action,
  onAction,
  busy,
  readAt,
  onReadAgain,
  onPut,
  onOut,
  onMove,
}: {
  /** Whether money can be put in and moved, in this browser. */
  open: boolean
  group: Read<YieldGroup> | undefined
  labels: Record<string, Read<PlaceLabel[] | null>>
  onLabel: (shown: ShownLabel) => void
  funds: SpendingFunds | null | undefined
  fundsPending: boolean
  /** The spending account's address, or null when this device has none. */
  owner: string | null
  /** The address as a link, for the spending account's heading. */
  account: ReactNode
  action: YieldAction
  onAction: (action: YieldAction) => void
  busy: string | null
  /** When the pool was read, in words. */
  readAt: string | null
  onReadAgain: () => void
  onPut: (venue: YieldVenue, amount: bigint) => void
  onOut: (venue: YieldVenue) => void
  onMove: (from: YieldVenue, to: YieldVenue, amount: bigint | null) => void
}) {
  const limits = depositLimits()!
  const pending = isPending(group)
  const read = group?.value?.venues
  const venues = pending ? [] : read && read.length > 0 ? read : unreadPlaces()
  const into = venues.find((venue) => !venue.takeOutOnly) ?? null
  const old = venues.find((venue) => venue.takeOutOnly && heldIn(venue) > 0n) ?? null
  const held = venues.reduce((sum, venue) => sum + heldIn(venue), 0n)
  const rate = rateOnHeld(venues)
  const unread = venues.filter((venue) => venue.figures === null)
  const noneRead = unread.length > 0 && unread.length === venues.length
  const usdc = funds === null ? 0n : funds ? (funds.canHold ? funds.usdc : 0n) : undefined
  const figure = (shown: ReactNode) => (owner === null ? '—' : fundsPending ? <Pending /> : funds === undefined ? 'could not be read' : shown)

  const showYours = open || held > 0n
  const yours = showYours && (
    <div key="yours" data-area="yours" className="veil-yield-garden" role="group" aria-label="Yours, lent out">
      <Plant stage={plantStage(held)} className="veil-yield-garden__plant" />
      <div className="veil-yield-garden__words">
        <p className="veil-yield-garden__label">Yours, lent out</p>
        <p className="veil-yield-garden__figure">{pending ? <Pending width="3em" /> : noneRead ? '—' : formatAmount(held)}</p>
        <p className="veil-small">
          {pending
            ? ' '
            : noneRead
              ? 'What you have in the pool could not be read.'
              : rate !== null
                ? `USDC, earning an estimated ${formatApy(rate)} a year.${unread.length > 0 ? ` ${unread[0].name} could not be read.` : ''}`
                : unread.length > 0
                  ? `Nothing in ${venues.find((venue) => venue.figures)?.name}. ${unread[0].name} could not be read.`
                  : 'Nothing in yet. The plant grows with what you put in.'}
        </p>
      </div>
    </div>
  )

  const places = (
    <section key="places" aria-labelledby="yield-place" data-area="places" className="veil-yield-group">
      <header className="veil-yield-group__head">
        <div>
          <h2 id="yield-place" className="veil-h2">
            {old ? 'Where your USDC is' : 'Where it goes'}
          </h2>
          <p className="veil-small">{readAt ? `Read at ${readAt}.` : ' '}</p>
        </div>
        <button type="button" onClick={onReadAgain} disabled={busy !== null || pending} className="veil-chip">
          Read again
        </button>
      </header>
      {group?.error !== undefined && (
        <p className="veil-error" role="alert">
          {group.value ? 'The pool did not answer just now. What is shown is from the last read.' : 'The pool could not be read just now.'}
        </p>
      )}
      <PlaceList venues={venues} greyed={[]} pending={pending} expected={1} labels={labels} onLabel={onLabel} />
      <details className="veil-yield-note">
        <summary>How the rate is estimated</summary>
        <p className="veil-hint">{rateNote()}</p>
      </details>
    </section>
  )

  const ticket = (
    <LendTicket
      key="ticket"
      open={open}
      limits={limits}
      action={action}
      onAction={onAction}
      venues={venues}
      pending={pending}
      spending={funds}
      spendingPending={fundsPending}
      busy={busy}
      ready={owner !== null}
      onPut={onPut}
      onOut={onOut}
    />
  )

  return (
    <>
      {old && <OldPool from={old} to={into} open={open} stopped={busy !== null || owner === null} moving={busy === 'move'} onMove={onMove} />}
      {/* What is yours, the ticket, then the pool behind it. Closed, the ticket says so first. */}
      <div className="veil-yield-grid is-lend" data-closed={open ? undefined : ''} data-yours={showYours ? '' : undefined}>
        {open ? [yours, ticket, places] : [ticket, yours, places]}
        <section key="side" aria-label="Your spending account" data-area="side" className="veil-yield-part">
          <header>
            <h2 className="veil-h3">Spending account</h2>
            {account}
          </header>
          <dl className="veil-rows">
            <Row label="USDC">{figure(usdc ? formatAmount(usdc) : 'none yet')}</Row>
            <Row label="XLM free">{figure(formatAmount(funds?.xlm ?? 0n))}</Row>
          </dl>
          <p className="veil-hint">USDC goes in from here and comes back here. Its XLM pays each network fee.</p>
        </section>
      </div>
    </>
  )
}
