'use client'

/**
 * The places of the yield screen's group (app/yield), by estimated rate,
 * highest first: what each pays, and the spending account's money in it when
 * there is some. The labels Veil read of it, among them what is in it and
 * what is free to take out now, wait under "How Veil knows", so the list stays
 * short; each label opens the read behind it. A place that could not be read says why,
 * after those that were. On testnet, Spectra stands greyed at the foot: it is on mainnet only.
 */
import { Pending } from '@/components/ui/primitives'
import { isPending, type Read } from '@/hooks/useReads'
import { poolStatusInfo } from '@/lib/blendStatus'
import { formatApy } from '@/lib/blendReserves'
import type { PlaceLabel } from '@/lib/yield/labels'
import { formatAmount, type GreyedVenue, type YieldVenue } from '@/lib/yield/venues'

import type { SheetLabel, ShownLabel } from './LabelSheet'
import { kindOf, olderPoolBehind } from './ui'

/** When Veil read Spectra's list of its deployed contracts, and its router's id on testnet. */
const SPECTRA_READ_AT = Date.UTC(2026, 11, 18, 11, 40)

/** Spectra's own list of the contracts it has deployed, by network. */
export const SPECTRA_CONTRACTS_PAGE = 'https://dev.spectra.finance/docs/technical-reference/deployed-contracts'

/** Why Spectra holds no test USDC, with the reads that show it. */
export function greyedLabel(place: GreyedVenue): SheetLabel {
  return {
    title: 'Not on testnet',
    text:
      `${place.name}’s own list of its deployed contracts names its router under Stellar mainnet, and lists nothing ` +
      'for Stellar’s testnet. On testnet the router’s id answers “Contract not found”, so there is nothing here to put ' +
      'test USDC into.',
    reads: [
      {
        command: SPECTRA_CONTRACTS_PAGE,
        returned: `Stellar mainnet: Router ${place.id}, and seven other contracts. No Stellar testnet contracts are listed.`,
        at: SPECTRA_READ_AT,
      },
      {
        command: `stellar contract info interface --network testnet --id ${place.id}`,
        returned: `error: Contract not found: ${place.id}`,
        at: SPECTRA_READ_AT,
      },
    ],
    working: null,
    links: [{ title: 'Spectra: deployed contracts', url: SPECTRA_CONTRACTS_PAGE }],
    unread: false,
  }
}

function Labels({
  name,
  read,
  onLabel,
}: {
  name: string
  read: Read<PlaceLabel[] | null> | undefined
  onLabel: (shown: ShownLabel) => void
}) {
  if (isPending(read)) {
    return (
      <p className="veil-place__note">
        <Pending width="14em" label={`Reading the labels on ${name}`} />
      </p>
    )
  }
  const labels = read?.value
  if (!labels || labels.length === 0) {
    return <p className="veil-place__note">Its labels could not be read just now.</p>
  }
  return (
    <>
      <ul className="veil-place__labels" aria-label={`Labels on ${name}`}>
        {labels.map((label) => (
          <li key={label.id} data-unread={label.unread || undefined}>
            <button type="button" aria-haspopup="dialog" onClick={() => onLabel({ place: name, label })}>
              {label.title}
            </button>
          </li>
        ))}
      </ul>
      {read?.error !== undefined && <p className="veil-place__note">These labels are from the last read: the latest did not answer.</p>}
    </>
  )
}

function Place({
  venue,
  labels,
  onLabel,
  first,
}: {
  venue: YieldVenue
  labels: Read<PlaceLabel[] | null> | undefined
  onLabel: (shown: ShownLabel) => void
  /** The first of them, which the tour points at (lib/defiTour.ts). */
  first: boolean
}) {
  const { figures } = venue
  const status = venue.kind === 'pool' && figures ? poolStatusInfo(venue.status) : null
  const held = figures?.held ?? null
  const olderPool = olderPoolBehind(venue)
  return (
    <li className="veil-place" data-tour={first ? 'yield-place' : undefined} data-unread={figures ? undefined : ''}>
      <div className="veil-place__top">
        <div>
          <h3 className="veil-h3">{venue.name}</h3>
          <p className="veil-place__kind">{venue.takeOutOnly ? 'An older Blend lending pool' : kindOf(venue)}</p>
        </div>
        {figures ? (
          <p className="veil-place__rate">
            <strong>{formatApy(figures.rate)}</strong>
            <span>a year, estimated</span>
          </p>
        ) : (
          <p className="veil-place__rate is-off">
            <strong>Not read</strong>
          </p>
        )}
      </div>

      {!figures && <p className="veil-place__note">{venue.unread}</p>}
      {olderPool && (
        <p className="veil-place__note">Its strategy lends in {olderPool}, an older Blend pool this page puts nothing into itself.</p>
      )}
      {held !== null && held > 0n && (
        <p className="veil-place__yours">
          Yours here <strong>{formatAmount(held)}</strong>
        </p>
      )}

      {status?.label && (
        <p className="veil-state" data-tone="off">
          {status.label}
        </p>
      )}

      <details className="veil-place__more">
        <summary>How Veil knows</summary>
        <Labels name={venue.name} read={labels} onLabel={onLabel} />
      </details>
    </li>
  )
}

function Greyed({ place, onLabel }: { place: GreyedVenue; onLabel: (shown: ShownLabel) => void }) {
  const label = greyedLabel(place)
  return (
    <li className="veil-place" data-greyed="">
      <div className="veil-place__top">
        <div>
          <h3 className="veil-h3">{place.name}</h3>
          <p className="veil-place__kind">Not on testnet</p>
        </div>
        <p className="veil-place__rate is-off">
          <strong>Mainnet only</strong>
        </p>
      </div>
      <details className="veil-place__more">
        <summary>How Veil knows</summary>
        <p className="veil-place__note">{place.note}</p>
        <ul className="veil-place__labels" aria-label={`Labels on ${place.name}`}>
          <li>
            <button type="button" aria-haspopup="dialog" onClick={() => onLabel({ place: place.name, label })}>
              {label.title}
            </button>
          </li>
        </ul>
      </details>
    </li>
  )
}

export function PlaceList({
  venues,
  greyed,
  pending,
  labels,
  onLabel,
  expected = 2,
}: {
  /** In the order to show them: by rate, highest first, then any not read. */
  venues: readonly YieldVenue[]
  greyed: readonly GreyedVenue[]
  /** The places are being read for the first time. */
  pending: boolean
  /** Each place's labels, by its contract. */
  labels: Record<string, Read<PlaceLabel[] | null>>
  onLabel: (shown: ShownLabel) => void
  /** How many places to leave room for while they are read. */
  expected?: number
}) {
  return (
    <ol className="veil-places" aria-label="Places, by estimated rate" aria-busy={pending || undefined}>
      {pending
        ? Array.from({ length: expected }, (_, i) => (
            <li key={i} className="veil-place" data-tour={i === 0 ? 'yield-place' : undefined} aria-hidden="true">
              <div className="veil-place__top">
                <Pending width="9em" />
                <Pending width="4em" />
              </div>
              <Pending width="100%" />
            </li>
          ))
        : venues.map((venue, i) => <Place key={venue.id} venue={venue} labels={labels[venue.id]} onLabel={onLabel} first={i === 0} />)}
      {greyed.map((place) => (
        <Greyed key={place.id} place={place} onLabel={onLabel} />
      ))}
    </ol>
  )
}
