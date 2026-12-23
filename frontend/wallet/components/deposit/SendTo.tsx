'use client'

/** What Send says of a deposit address (W…): whose wallet it pays, and what was asked for in the link it came with. */
import { useEffect, useRef } from 'react'

import { TryTestnet } from '@/components/defi/TryTestnet'
import { shortAddress } from '@/lib/about'
import { depositAddresses } from '@/lib/depositAddresses'
import { payPath, sendPath, toPay, type DepositRequest } from '@/lib/depositToPay'
import type { PaidDeposit } from '@/lib/depositsPaid'
import type { CameIn } from '@/lib/muxedDeposits'
import type { Money } from '@/lib/muxedPayment'
import { walletSession } from '@/lib/walletStorage'

import { TxLink } from '@/components/ui/Job'

import { asksFor, money, moneyOf } from './words'

const isOwn = ({ contract }: DepositRequest) => contract === walletSession.getItem('invisible_wallet_address')

const askedFor = ({ asset, amount }: DepositRequest) => (asset && amount !== null ? money(amount, asset) : asksFor({ asset, amount }))

/** Whether the payment is another one than the link asked for. */
const differs = (asked: DepositRequest, pays: Money) =>
  (asked.asset !== null && asked.asset !== pays.asset) || (toPay(asked) !== null && toPay(asked) !== pays.amount)

/** The link's own rows. A note is anybody's words, so it stands in quotation marks and says whose it is. */
export function AskedRows({ to, asked }: { to: DepositRequest; asked: DepositRequest | null }) {
  if (!asked) return null
  return (
    <>
      {asked.asset && (
        <div>
          <dt>Asked for</dt>
          <dd>{askedFor(asked)}</dd>
        </div>
      )}
      {asked.rest !== undefined && (
        <div>
          <dt>Still to come</dt>
          <dd>{money(asked.rest, asked.asset!)}</dd>
        </div>
      )}
      {asked.note && (
        <div>
          <dt>{isOwn(to) ? 'Your note' : 'Their note'}</dt>
          <dd>
            <q dir="auto">{asked.note}</q>
          </dd>
        </div>
      )}
    </>
  )
}

/** Whose wallet an address pays, in one line: a person's own is said to be theirs. */
export function WhoseWallet({ to, contact }: { to: DepositRequest; contact?: string }) {
  return (
    <>
      <span className="veil-mono">{shortAddress(to.contract)}</span>
      {isOwn(to) ? ', your own' : contact ? `, ${contact}` : ''}
    </>
  )
}

/** What stands out, on the form and once more on the check: that a link was paid already, or that another payment is made than it asked for. */
export function Careful({ asked, already, pays }: { asked: DepositRequest | null; already: CameIn | 'unknown' | null; pays: Money | null }) {
  if (!asked) return null
  const paid = already !== null && already !== 'unknown' && (already.state === 'paid' || already.state === 'over') ? already : null
  const strong = 'text-[0.9375rem] font-semibold leading-normal'
  return (
    <>
      {paid && (
        <p className={strong} role="status">
          This was paid already: {moneyOf(paid.totals)} came in.{' '}
          <a href={payPath(asked)} target="_blank" rel="noopener" className="veil-inline">See it on the pay page</a>
        </p>
      )}
      {already === 'unknown' && <p className="veil-hint m-0!">Veil could not check just now whether this was paid already.</p>}
      {pays && differs(asked, pays) && (
        <p className={strong}>
          You were asked for {toPay(asked) === null ? asked.asset : money(toPay(asked)!, asked.asset!)}. This pays {money(pays.amount, pays.asset)}.
        </p>
      )}
    </>
  )
}

/** Under the field, once it holds a whole deposit address. */
export function DepositTo({ to, asked, already, doubt, contact, pays }: {
  to: DepositRequest
  /** The link it came with, if it came with one. */
  asked: DepositRequest | null
  /** What came in for that link before. */
  already: CameIn | 'unknown' | null
  /** A payment of this browser to the same address that may still go through. It is not paid again until that is known. */
  doubt: PaidDeposit | null
  /** What the person calls the wallet behind it, from their contacts. */
  contact?: string
  /** What the form would pay now, or null while that is not known. */
  pays: Money | null
}) {
  const own = isOwn(to)
  const name = own ? depositAddresses(to.contract).find(({ id }) => id === to.id)?.name : undefined
  return (
    <div className="mt-2 grid gap-2">
      <p className="veil-hint m-0!">
        {own
          ? `This is a deposit address of your own${name ? `, “${name}”` : ''}. The money goes from your spending account to your wallet, `
          : 'This is a deposit address: a wallet’s address with a number in it, so that they know who paid. It pays the wallet '}
        <span className="veil-mono text-fg">{shortAddress(to.contract)}</span>
        {contact && !own && `, ${contact} in your contacts`}.
      </p>
      {asked && (asked.asset || asked.note) && (
        <dl className="veil-rows">
          <AskedRows to={to} asked={asked} />
        </dl>
      )}
      {asked?.noteDropped && <p className="veil-hint m-0!">The note in this link is not shown. It is too long, or has characters that hide.</p>}
      {doubt ? (
        <div role="status">
          <p className="text-[0.9375rem] font-semibold leading-normal">
            You sent {money(doubt.amount, doubt.asset)} to this address a moment ago, and it is not confirmed yet.
          </p>
          <p className="veil-hint">Veil is finding out, which can take two minutes. Until then it does not pay this address again.</p>
          <p className="mt-2"><TxLink hash={doubt.hash} network={doubt.network} /></p>
        </div>
      ) : (
        <Careful asked={asked} already={already} pays={pays} />
      )}
    </div>
  )
}

/** On mainnet, for a link that is for the test network: nothing is filled in, and one press goes there with the same payment. */
export function DepositElsewhere({ request }: { request: DepositRequest }) {
  // It stands at the top of the form, and the link was pasted into a field further down.
  const note = useRef<HTMLDivElement>(null)
  // In braces: a new browser gives back a promise, which React takes for something to clean up.
  useEffect(() => { note.current?.scrollIntoView?.({ block: 'center' }) }, [request])
  return (
    <div ref={note} className="veil-note grid justify-items-start gap-3" role="status">
      <p>
        This payment{request.asset && request.amount !== null ? ` of ${money(toPay(request)!, request.asset)}` : ''} is for the test network, and your wallet is on
        mainnet. So nothing is filled in here. You can go there and pay it with test money.
      </p>
      <TryTestnet page={sendPath(request)} />
    </div>
  )
}
