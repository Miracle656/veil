/** Payments, newest first: how much, from whom, when, and the transaction. For the owner's screen and the payer's page alike. */
import { ArrowUpRight } from 'lucide-react'

import { explorer, shortAddress } from '@/components/defi/screen'
import type { MuxedDeposit } from '@/lib/muxedDeposits'
import type { VeilNetworkName } from '@/lib/network'
import { dateLabel, timeLabel } from '@/lib/timeLabel'

import { money } from './words'

/** Anybody can send crumbs, so there can be many. */
const MOST = 5

export function CameInList({ deposits, network, all, own, summed, dated }: {
  deposits: readonly MuxedDeposit[]
  /** Theirs, which on a pay page need not be the visitor's own. */
  network: VeilNetworkName
  /** Lists every one, and not only the newest few. */
  all?: boolean
  /** Transactions that this page sent itself. */
  own?: ReadonlySet<string>
  /** Their sum stands above, so one alone need not say it again. */
  summed?: boolean
  /** With the day and the year, also today: for a receipt, which is looked at later. */
  dated?: boolean
}) {
  const shown = [...deposits].reverse().slice(0, all ? undefined : MOST)
  const before = deposits.length - shown.length
  return (
    <>
      <ul className="veil-depo-in">
        {shown.map(({ eventId, amount, asset, from, to, at, txHash, many }) => (
          <li key={eventId}>
            <span className="veil-words">
              {!(summed && deposits.length === 1) && <strong>{money(amount, asset)}</strong>}
              <small>
                {many ? `${many.toLocaleString('en-US')} small ${many === 1 ? 'payment' : 'payments'} together, the last` : own?.has(txHash) ? 'From the test account this page made' : (
                  <>
                    {from === to ? 'From the same account, ' : 'From '}
                    <a
                      href={explorer(from.startsWith('C') ? 'contract' : 'account', from, network)}
                      target="_blank"
                      rel="noreferrer"
                      className="veil-inline veil-mono"
                    >
                      {shortAddress(from)}
                    </a>
                  </>
                )}
                , {(dated ? dateLabel : timeLabel)(Date.parse(at))}
              </small>
            </span>
            <a href={explorer('tx', txHash, network)} target="_blank" rel="noreferrer" className="veil-link">
              Transaction <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>
      {before > 0 && <p className="veil-small">And {before} before {shown.length === 1 ? 'this' : 'these'}.</p>}
    </>
  )
}
