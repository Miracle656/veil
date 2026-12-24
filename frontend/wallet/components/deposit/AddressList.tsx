/** The deposit addresses, newest first, each with how it stands. One at a time opens in its place (OpenAddress). */
import { useEffect, useRef } from 'react'
import { ChevronDown } from 'lucide-react'

import type { ChangedList } from '@/lib/depositAddresses'
import { onlyMovedElsewhere } from '@/lib/depositKind'
import type { SortedDeposits } from '@/lib/muxedDeposits'
import type { WalletSetup } from '@/lib/walletSetup'

import { OpenAddress } from './OpenAddress'
import { asksFor, cameInFigure, isPaid, money, standing } from './words'

function Item({ wallet, spending, setup, address, cameIn, open, focus, onOpen, onChanged, onTakenOff }: SortedDeposits['addresses'][number] & {
  wallet: string
  spending: string | null
  setup: WalletSetup | 'reading'
  open: boolean
  /** It was just made: the keyboard goes to it, as the form it was on is gone. */
  focus: boolean
  onOpen: (open: boolean) => void
  onChanged: (next: ChangedList) => void
  onTakenOff: (next: ChangedList) => void
}) {
  const row = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focus) row.current?.focus()
  }, [focus])
  const { word, tone } = standing(address, cameIn)
  const came = cameInFigure(cameIn)
  const only = address.kind === 'contract' && !open ? onlyMovedElsewhere(setup) : null
  const part = `deposit-${address.id}`
  return (
    <li>
      <h3>
        <button ref={row} type="button" className="veil-depo-row" aria-expanded={open} aria-controls={open ? part : undefined} onClick={() => onOpen(!open)}>
          <span className="veil-depo-row__in">
            <span className="veil-words">
              <strong id={`${part}-name`}>{address.name}</strong>
              <small>{isPaid(address, cameIn) ? `Asked for ${money(address.amount, address.asset)}` : asksFor(address)}</small>
              {only && <small>{only}</small>}
            </span>
            <span className="veil-depo-row__end">
              {came && <strong>{came}</strong>}
              <span className="veil-state" data-tone={tone}>{word}</span>
            </span>
          </span>
          <ChevronDown size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </h3>
      {open && (
        <div id={part} role="region" aria-labelledby={`${part}-name`}>
          <OpenAddress wallet={wallet} spending={spending} setup={setup} address={address} cameIn={cameIn} onChanged={onChanged} onTakenOff={onTakenOff} />
        </div>
      )}
    </li>
  )
}

export function AddressList({ wallet, spending, setup, addresses, open, made, onOpen, onChanged, onTakenOff }: {
  wallet: string
  /** This browser's spending account, and how the wallet is set up, as far as they are known: what an address on either is good for. */
  spending: string | null
  setup: WalletSetup | 'reading'
  addresses: SortedDeposits['addresses']
  /** The number of the one that is open. */
  open: string | null
  /** The number of the one that was made on this visit last. */
  made: string | null
  onOpen: (id: string | null) => void
  onChanged: (next: ChangedList) => void
  onTakenOff: (id: string, next: ChangedList) => void
}) {
  return (
    <ul className="veil-depo-list">
      {addresses.map(({ address, cameIn }) => (
        <Item
          key={address.id}
          wallet={wallet}
          spending={spending}
          setup={setup}
          address={address}
          cameIn={cameIn}
          open={open === address.id}
          focus={made === address.id}
          onOpen={(wanted) => onOpen(wanted ? address.id : null)}
          onChanged={onChanged}
          onTakenOff={(next) => onTakenOff(address.id, next)}
        />
      ))}
    </ul>
  )
}
