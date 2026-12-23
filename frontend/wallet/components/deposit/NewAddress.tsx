/**
 * Making a deposit address: a name for the owner, and, only if they like, what
 * to ask the payer for and a few words to them. It needs no passkey and sends
 * nothing: an address is only written down.
 */
import { useId, useState, type FormEvent } from 'react'

import {
  MAX_NAME,
  MAX_NOTE,
  depositAssets,
  makeDepositAddress,
  type ChangedList,
  type DepositAddress,
  type DepositAsset,
  type RefusedField,
} from '@/lib/depositAddresses'
import { latestLedger } from '@/lib/muxedDeposits'
import type { VeilNetworkName } from '@/lib/network'

/** The address works without the ledger it was made in, so a slow network does not hold it up. */
const LEDGER_WAIT_MS = 4_000

export function NewAddress({ wallet, network, first, onMade, onCancel }: {
  wallet: string
  network: VeilNetworkName
  /** The list is empty: this is what the page is for now, and there is nothing to go back to. */
  first: boolean
  onMade: (made: DepositAddress, next: ChangedList) => void
  onCancel: () => void
}) {
  const id = useId()
  const [name, setName] = useState('')
  const [asset, setAsset] = useState<DepositAsset | null>(null)
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [making, setMaking] = useState(false)
  const [refused, setRefused] = useState<{ reason: string; field?: RefusedField } | null>(null)
  /** What a field is described by: why it was refused, then its hint. */
  const describes = (field: RefusedField) =>
    refused?.field === field
      ? { 'aria-invalid': true, 'aria-describedby': `${id}-refused ${id}-${field}-hint` }
      : { 'aria-describedby': `${id}-${field}-hint` }

  const make = async (event: FormEvent) => {
    event.preventDefault()
    if (making) return
    setMaking(true)
    setRefused(null)
    // Without a name it is refused at once: nothing is asked of the network for it.
    const fromLedger = name.trim() ? await latestLedger(network, AbortSignal.timeout(LEDGER_WAIT_MS)) : null
    const result = makeDepositAddress(wallet, { name, asset, amount: asset ? amount : '', note, fromLedger })
    setMaking(false)
    if (result.ok) onMade(result.made, result)
    else {
      setRefused(result)
      if (result.field) document.getElementById(`${id}-${result.field}`)?.focus()
    }
  }

  return (
    <form className="veil-form on-sand veil-depo-new" aria-labelledby={`${id}-title`} onSubmit={make} noValidate>
      <h2 id={`${id}-title`} className="veil-h2" tabIndex={-1}>
        {first ? 'Make your first address' : 'New address'}
      </h2>
      <div>
        <label htmlFor={`${id}-name`} className="veil-label">Who or what is it for?</label>
        <input
          id={`${id}-name`}
          className="input-field"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Kemi, or Invoice 104"
          autoComplete="off"
          {...describes('name')}
        />
        <p id={`${id}-name-hint`} className="veil-hint">Only you see this name. At most {MAX_NAME} characters.</p>
      </div>
      <div className="veil-depo-new__asks">
        <fieldset className="veil-depo-new__assets">
          <legend className="veil-label">What do you ask for?</legend>
          {([null, ...depositAssets(network).map(({ code }) => code)] as (DepositAsset | null)[]).map((code) => (
            <button key={code ?? 'any'} type="button" className="veil-chip" aria-pressed={asset === code} onClick={() => setAsset(code)}>
              {code ?? 'Any'}
            </button>
          ))}
        </fieldset>
        {asset && (
          <div>
            <label htmlFor={`${id}-amount`} className="veil-label">How much {asset}?</label>
            <input
              id={`${id}-amount`}
              className="input-field"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Any amount"
              autoComplete="off"
              {...describes('amount')}
            />
            <p id={`${id}-amount-hint`} className="veil-hint">Leave it empty and the payer decides.</p>
          </div>
        )}
      </div>
      <div>
        <label htmlFor={`${id}-note`} className="veil-label">A few words to the payer</label>
        <input
          id={`${id}-note`}
          className="input-field"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional"
          autoComplete="off"
          {...describes('note')}
        />
        <p id={`${id}-note-hint`} className="veil-hint">Anybody with the pay link can read them. At most {MAX_NOTE} characters.</p>
      </div>
      {refused && <p id={`${id}-refused`} role="alert" className="veil-error">{refused.reason}</p>}
      <div className="veil-depo-new__go">
        <button type="submit" className="veil-btn" aria-disabled={making}>{making ? 'Making it…' : 'Make address'}</button>
        {!first && <button type="button" className="veil-btn veil-btn--line" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  )
}
