/**
 * Making a deposit address: a name for the owner, and, only if they like, what
 * to ask the payer for and a few words to them. It needs no passkey and sends
 * nothing: an address is only written down.
 *
 * One on the spending account (M…) is made only when this browser has the key of
 * that account, and the account can take what is asked for: Stellar refuses a
 * payment in an asset that an account was not told to hold.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'

import {
  MAX_NAME,
  MAX_NOTE,
  depositAssets,
  makeDepositAddress,
  readAmount,
  type ChangedList,
  type DepositAddress,
  type DepositAsset,
  type RefusedField,
} from '@/lib/depositAddresses'
import { DEPOSIT_NETWORKS, tooMuchAtOnce } from '@/lib/depositNetworks'
import { kindOfNew } from '@/lib/depositKind'
import { keyMayBeLostText, peekFeePayerKeypair } from '@/lib/feePayer'
import { latestLedger } from '@/lib/muxedDeposits'
import type { VeilNetworkName } from '@/lib/network'
import { readCanTake, takes, takesNow, type CanTake } from '@/lib/spendingReady'
import { getWalletSetup } from '@/lib/walletDeployment'

import { listOf } from './words'

/** How long making an address waits for the network's last ledger, which says from where to look for payments. */
const LEDGER_WAIT_MS = 4_000
/** The same where an address is not made without it, and none was read as the form opened. */
const LEDGER_LONGEST_WAIT_MS = 15_000
/** How long it waits to hear what the spending account can take now. */
const ACCOUNT_WAIT_MS = 12_000

const NO_ANSWER = 'Stellar did not answer just now, so the address was not made. Try again in a moment.'

/** Why no address that asks for this can be made on the spending account, or null when one can. */
function cannotTake(can: CanTake, asset: DepositAsset | null, amount: bigint | null): string | null {
  if (!can.open) return 'Your spending account is not open on Stellar, so a payment to it would be refused. Open Home, which says what to do.'
  if (asset && !can.room[asset]) return `Your spending account cannot hold ${asset} yet, so Stellar would refuse the payment.`
  return takes(can, asset, amount) ? null : `Your spending account cannot hold that much more ${asset}, so Stellar would refuse the payment.`
}

/** What was typed when the person left to add an asset, so that it is still there when they come back. In memory alone, and used once. */
let draft: { of: string; name: string; asset: DepositAsset | null; amount: string; note: string } | null = null
/** Whether the form was left to add an asset: the page then opens on it again. */
export const isHalfWritten = (network: VeilNetworkName, wallet: string): boolean => draft?.of === `${network} ${wallet}`

export function NewAddress({ wallet, network, spending, first, onMade, onCancel, onKindChanged }: {
  wallet: string
  network: VeilNetworkName
  /** The spending account it is made on, and what that could take a moment ago. Null when it is made on the wallet's own contract. */
  spending: { account: string; can: CanTake } | null
  /** The list is empty: this is what the page is for now, and there is nothing to go back to. */
  first: boolean
  onMade: (made: DepositAddress, next: ChangedList) => void
  onCancel: () => void
  /** The wallet was set up somewhere else since the page opened, so another kind of address is to be made. */
  onKindChanged: () => void
}) {
  const id = useId()
  const of = `${network} ${wallet}`
  const before = useRef(draft?.of === of ? draft : null).current
  useEffect(() => { draft = null }, [])
  const [name, setName] = useState(before?.name ?? '')
  const [asset, setAsset] = useState<DepositAsset | null>(before?.asset ?? null)
  const [amount, setAmount] = useState(before?.amount ?? '')
  const [note, setNote] = useState(before?.note ?? '')
  const leave = () => { draft = { of, name, asset, amount, note } }
  const [making, setMaking] = useState(false)
  // On mainnet, looking through a week of ledgers takes minutes, for the owner's page and for whoever pays.
  const needsLedger = DEPOSIT_NETWORKS[network].realMoney
  /** The last ledger as the form opened: a little early, which costs nothing, when a later one does not come in time. */
  const early = useRef<number | null>(null)
  useEffect(() => {
    if (!needsLedger) return
    const stop = new AbortController()
    void latestLedger(network, stop.signal).then((ledger) => { early.current ??= ledger })
    return () => stop.abort()
  }, [needsLedger, network])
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
    let fromLedger: number | null = null
    if (name.trim()) {
      const longer = needsLedger && early.current === null
      const [ledger, can, kind] = await Promise.all([
        latestLedger(network, AbortSignal.timeout(longer ? LEDGER_LONGEST_WAIT_MS : LEDGER_WAIT_MS)),
        // Again, and not only as the page opened: it could take less since.
        spending && readCanTake(network, spending.account, AbortSignal.timeout(ACCOUNT_WAIT_MS)).catch(() => 'unknown' as const),
        // The phone app may have set the wallet up while this page was open: money on its contract could then not be moved from here.
        spending ? ('account' as const) : getWalletSetup(wallet).then((setup) => kindOfNew(network, setup)),
      ])
      fromLedger = ledger ?? early.current
      const no =
        can === 'unknown' || kind === null || (needsLedger && fromLedger === null)
          ? NO_ANSWER
          : spending && peekFeePayerKeypair()?.publicKey() !== spending.account
            ? 'This browser no longer has the key of your spending account, so the address was not made. Load this page again.'
            : can && cannotTake(can, asset, asset && amount.trim() ? readAmount(amount) : null)
      if (!no && !spending && kind !== 'contract') {
        setMaking(false)
        setRefused({ reason: 'Your wallet was set up somewhere else while this page was open. A new address now pays your spending account, where you can use the money at once. Press Make address again.' })
        onKindChanged()
        return
      }
      if (no) {
        setMaking(false)
        setRefused({ reason: no })
        return
      }
    }
    const result = makeDepositAddress(wallet, { name, asset, amount: asset ? amount : '', note, fromLedger, ...(spending && { account: spending.account }) })
    setMaking(false)
    if (result.ok) onMade(result.made, result)
    else {
      setRefused(result)
      if (result.field) document.getElementById(`${id}-${result.field}`)?.focus()
    }
  }

  const now = spending && takesNow(spending.can, network)
  /** Real money may come to this account for years, on an address that is out of the person's hands. */
  const mayBeLost = spending && DEPOSIT_NETWORKS[network].realMoney ? keyMayBeLostText() : null
  const { mostAtOnce } = DEPOSIT_NETWORKS[network]
  const typed = asset ? readAmount(amount.trim()) : null
  /** Veil's own Send pays so much at a time (lib/depositNetworks.ts), so a payer with Veil needs more than one payment. */
  const large = asset !== null && typed !== null && tooMuchAtOnce(network, asset, typed) !== null
  const missing = now && (asset ? now.not.includes(asset) : now.not.length > 0)

  return (
    <form className="veil-form on-sand veil-depo-new" aria-labelledby={`${id}-title`} onSubmit={make} noValidate>
      <h2 id={`${id}-title`} className="veil-h2" tabIndex={-1}>
        {first ? 'Make your first address' : 'New address'}
      </h2>
      {mayBeLost && <p role="note" className="veil-error">{mayBeLost} Money that comes in to a new address lands in that account.</p>}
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
      {large && (
        <p className="veil-small" role="status">
          For now Veil’s own Send pays at most {mostAtOnce} {asset} at a time, so somebody with a Veil wallet pays this in parts. Other wallets can pay it at once.
        </p>
      )}
      {missing && (
        <p className="veil-small" role="status">
          {asset ? (
            <>
              <strong>Your spending account cannot hold {asset} yet</strong>, so Stellar would refuse the payment. <Link href={`/assets?add=${asset}&back=address`} onClick={leave} className="veil-inline">Add {asset} in Assets</Link>{' '}
              first, then come back.
            </>
          ) : (
            <>
              Your spending account can take {listOf(now.can, 'and')} now. A payment in {listOf(now.not, 'or')} would be refused until you{' '}
              <Link href={`/assets?${now.not.length === 1 ? `add=${now.not[0]}&` : ''}back=address`} onClick={leave} className="veil-inline">add it in Assets</Link>.
            </>
          )}
        </p>
      )}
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
