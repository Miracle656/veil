'use client'

/** What Send says of an address with a number in it (W… or M…): whom it pays, and what was asked for in the link it came with. */
import { useEffect, useRef, useState } from 'react'

import { TryTestnet } from '@/components/defi/TryTestnet'
import { shortAddress } from '@/lib/about'
import { depositAddresses } from '@/lib/depositAddresses'
import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import { asDepositAsset, behindAddress, payPath, sendPath, toPay, type DepositRequest, type PaidBehind } from '@/lib/depositToPay'
import { CANNOT_PAY, type Payee } from '@/lib/depositPayee'
import type { PaidDeposit } from '@/lib/depositsPaid'
import type { CameIn } from '@/lib/muxedDeposits'
import { NETWORK_NOT_KEPT_MESSAGE, getNetworkName, setActiveNetwork } from '@/lib/network'
import type { PaidAsset } from '@/lib/spendingPayment'
import { walletLocal, walletSession } from '@/lib/walletStorage'

import { TxLink, WholeAddress } from '@/components/ui/Job'

import { asksFor, money, moneyOf } from './words'

/** What the form would pay, or what was put before the person. */
interface Pays {
  asset: PaidAsset
  /** In smallest units. */
  amount: bigint
}

/** The name the person gave an address of their own. */
function ownName(to: PaidBehind): string | undefined {
  return depositAddresses(walletSession.getItem('invisible_wallet_address') ?? '').find(({ on, id }) => on === to.is && id === to.id)?.name
}

function isOwn({ address }: Pick<DepositRequest, 'address'>): boolean {
  const to = behindAddress(address)
  return to !== null && to.is === (to.kind === 'contract' ? walletSession.getItem('invisible_wallet_address') : walletLocal.getItem('veil_signer_public_key'))
}

const askedFor = ({ asset, amount }: DepositRequest) => (asset && amount !== null ? money(amount, asset) : asksFor({ asset, amount }))

/** Whether the payment is another one than the link asked for. */
const differs = (asked: DepositRequest, pays: Pays) =>
  (asked.asset !== null && asked.asset !== asDepositAsset(pays.asset, asked.network)) || (toPay(asked) !== null && toPay(asked) !== pays.amount)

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

/** On the form, where paying one is new: how much at a time, and what the fee needs. */
export function NewWithRealMoney({ fee }: { fee: boolean }) {
  const { mostAtOnce, room } = DEPOSIT_NETWORKS[getNetworkName()]
  if (mostAtOnce === null) return null
  return (
    <p className="veil-hint m-0!">
      New with real money: Veil pays at most {mostAtOnce} at a time.{fee && ` Keep about ${room} XLM free in your spending account for the fee.`}
    </p>
  )
}

/** A payment of this browser to the same address that may still go through. Nothing more is paid to it until that is known. */
export function OnItsWay({ doubt }: { doubt: PaidDeposit }) {
  return (
    <div role="status">
      <p className="text-[0.9375rem] font-semibold leading-normal">
        You sent {money(doubt.amount, doubt.asset)} to this address a moment ago, and it is not confirmed yet.
      </p>
      <p className="veil-hint">Veil is finding out, which can take two minutes. Until then it does not pay this address again.</p>
      <p className="mt-2"><TxLink hash={doubt.hash} network={doubt.network} /></p>
    </div>
  )
}

/** A payment of this browser to the same address that went through a moment ago. It can be paid again, but not by mistake. */
export function JustPaid({ paid }: { paid: PaidDeposit | null }) {
  if (!paid) return null
  return (
    <p className="text-[0.9375rem] font-semibold leading-normal" role="status">
      You paid {money(paid.amount, paid.asset)} to this address a moment ago, and it went through. This is one more payment.
    </p>
  )
}

/** What stands out, on the form and once more on the check: that a link was paid already, or that another payment is made than it asked for. */
export function Careful({ asked, already, pays }: { asked: DepositRequest | null; already: CameIn | 'unknown' | null; pays: Pays | null }) {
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
          You were asked for {toPay(asked) === null ? asked.asset : money(toPay(asked)!, asked.asset!)}. This pays {money(pays.amount, pays.asset.code)}.
        </p>
      )}
    </>
  )
}

/** Under the field, once it holds a whole deposit address. */
export function DepositTo({ to, asked, already, doubt, paid, contact, pays }: {
  to: DepositRequest
  /** The link it came with, if it came with one. */
  asked: DepositRequest | null
  /** What came in for that link before. */
  already: CameIn | 'unknown' | null
  /** A payment of this browser to the same address that may still go through. It is not paid again until that is known. */
  doubt: PaidDeposit | null
  /** One that went through a moment ago. */
  paid: PaidDeposit | null
  /** What the person calls the wallet behind it, from their contacts. */
  contact?: string
  /** What the form would pay now, or null while that is not known. */
  pays: Pays | null
}) {
  const behind = behindAddress(to.address)
  const own = isOwn(to)
  const name = own && behind?.kind === 'contract' ? ownName(behind) : undefined
  return (
    <div className="mt-2 grid gap-2">
      {behind?.kind === 'contract' && <p className="veil-hint m-0!">
        {own
          ? `This is a deposit address of your own${name ? `, “${name}”` : ''}. The money goes from your spending account to your wallet, `
          : 'This is a deposit address: a wallet’s address with a number in it, so that they know who paid. It pays the wallet '}
        <span className="veil-mono text-fg">{shortAddress(to.contract)}</span>
        {contact && !own && `, ${contact} in your contacts`}.
      </p>}
      {(behind?.kind === 'contract' || asked) && <NewWithRealMoney fee={behind?.kind === 'contract'} />}
      {asked && (asked.asset || asked.note) && (
        <dl className="veil-rows">
          <AskedRows to={to} asked={asked} />
        </dl>
      )}
      {asked?.noteDropped && <p className="veil-hint m-0!">The note in this link is not shown. It is too long, or has characters that hide.</p>}
      {doubt ? (
        <OnItsWay doubt={doubt} />
      ) : (
        <>
          <JustPaid paid={paid} />
          <Careful asked={asked} already={already} pays={pays} />
        </>
      )}
    </div>
  )
}

/** Under the field, once it holds a whole M… address: whom it pays. An exchange gives such addresses too, so only one from a pay link is called Veil's. */
export function NumberedTo({ to, contact, deposit, own }: { to: PaidBehind; contact?: string; deposit: boolean; own: boolean }) {
  if (own) return <PaysYourself to={to} />
  return (
    <p className="veil-hint">
      {deposit ? 'This is a deposit address: an account’s address with a number in it, so that they know who paid.' : 'This address has a number in it, so that they know who paid.'}{' '}
      It pays the account <span className="veil-mono text-fg">{shortAddress(to.is)}</span>
      {contact && `, ${contact} in your contacts`}, on {/* The address is the same on both, and does not say it. */}
      {DEPOSIT_NETWORKS[getNetworkName()].realMoney ? 'mainnet' : 'the test network'}. You need no memo.
    </p>
  )
}

/** A payment to an address on the very account that pays. It is a real one, with its number, and a way to see an address work. */
export function PaysYourself({ to }: { to: PaidBehind }) {
  const name = ownName(to)
  return (
    <p className="veil-hint">
      This address is your own{name && <>, <q dir="auto">{name}</q></>}. The money goes out and comes straight back to your spending account, so only
      the network fee is spent. Good for trying it.
    </p>
  )
}

/** The same on the check, in full: the account in the address, and its number. */
export function WhoseAccount({ to, contact }: { to: PaidBehind; contact?: string }) {
  return (
    <>
      <div>
        <dt>The account in it</dt>
        <dd>
          {contact && <p className="mb-1">{contact}</p>}
          <WholeAddress value={to.is} />
        </dd>
      </div>
      <div>
        <dt>The number in it</dt>
        <dd className="veil-mono">{to.id}</dd>
      </div>
    </>
  )
}

/** Why the account in an address cannot be paid this, or that it is still being looked up. */
export function AccountNote({ reading, unknown, why, again }: { reading: boolean; unknown: boolean; why: string | null; again: () => void }) {
  if (reading) return <p className="veil-hint">Looking up the account in this address…</p>
  if (unknown) {
    return (
      <p className="veil-hint">
        Veil could not look up the account in this address just now. It looks again before you pay.{' '}
        <button type="button" className="veil-link" onClick={again}>Try again</button>
      </p>
    )
  }
  return why ? <p className="veil-error mt-2">{why}</p> : null
}

/** Why the wallet behind an address cannot be paid, or that it is still being looked up. */
export function PayeeNote({ is, again }: { is: Exclude<Payee, 'ready'> | 'reading'; again: () => void }) {
  if (is === 'reading') return <p className="veil-hint">Looking up the wallet behind this address on Stellar…</p>
  return (
    <p className="veil-error mt-2">
      {CANNOT_PAY[is]}{' '}
      {is === 'unknown' && <button type="button" className="veil-link" onClick={again}>Try again</button>}
    </p>
  )
}

/** To mainnet with the same payment: the other way round from TryTestnet, and it says that the money is real. */
export function GoToMainnet({ page }: { page: string }) {
  const [state, setState] = useState<'ready' | 'switching' | 'failed'>('ready')
  return (
    <>
      <button
        type="button"
        className="veil-btn"
        disabled={state === 'switching'}
        onClick={() => {
          setState('switching')
          if (!setActiveNetwork('mainnet', page)) setState('failed')
        }}
      >
        {state === 'switching' ? 'Switching…' : 'Go to mainnet'}
      </button>
      {state === 'failed' && <p role="alert" className="veil-error">{NETWORK_NOT_KEPT_MESSAGE}</p>}
    </>
  )
}

/** For a link that is for the other network than the wallet is on: nothing is filled in, and one press goes there with the same payment. */
export function DepositElsewhere({ request }: { request: DepositRequest }) {
  // It stands at the top of the form, and the link was pasted into a field further down.
  const note = useRef<HTMLDivElement>(null)
  // In braces: a new browser gives back a promise, which React takes for something to clean up.
  useEffect(() => { note.current?.scrollIntoView?.({ block: 'center' }) }, [request])
  const payment = `This payment${request.asset && request.amount !== null ? ` of ${money(toPay(request)!, request.asset)}` : ''}`
  return (
    <div ref={note} className="veil-note grid justify-items-start gap-3" role="status">
      {request.network === 'mainnet' ? (
        <>
          <p>{payment} is for mainnet, in real money, and your wallet is on the test network. So nothing is filled in here.</p>
          <GoToMainnet page={sendPath(request)} />
        </>
      ) : (
        <>
          <p>
            {payment} is for the test network, and your wallet is on
            mainnet. So nothing is filled in here. You can go there and pay it with test money.
          </p>
          <TryTestnet page={sendPath(request)} />
        </>
      )}
    </div>
  )
}
