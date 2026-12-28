'use client'

/**
 * Deposit addresses: one for each customer or invoice, all paying this wallet
 * (lib/depositAddresses.ts), and what came in to each (hooks/useDeposits.ts).
 * With none yet, an example shows what they are for, and making the first is the
 * page's one block of colour. After that it is the address that is open, or a
 * new one, and never both.
 *
 * Making an address asks no passkey, as nothing is signed or sent. It works with
 * test money and with real money (lib/depositsOpen.ts). Which kind
 * is made, on the wallet's contract or on the spending account, is decided in
 * lib/depositKind.ts. The list is there whatever that says: only a new address waits
 * for it, and for the account to be ready (SpendingNotReady).
 */
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { TryTestnet } from '@/components/defi/TryTestnet'
import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { AddressList } from '@/components/deposit/AddressList'
import { BeforeAfter } from '@/components/deposit/BeforeAfter'
import { CameInList } from '@/components/deposit/CameInList'
import { KeepList } from '@/components/deposit/KeepList'
import { NewAddress, isHalfWritten } from '@/components/deposit/NewAddress'
import { RealMoneyFacts, TryFirst, XlmToMoveIt, whatMovingTakes } from '@/components/deposit/RealMoney'
import { spendingNotReady } from '@/components/deposit/SpendingNotReady'
import { money } from '@/components/deposit/words'
import { PageHeader, Pending } from '@/components/ui/primitives'
import { useAddressKind } from '@/hooks/useAddressKind'
import { useDeposits, type Deposits } from '@/hooks/useDeposits'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { useSessionWallet } from '@/hooks/useSessionWallet'
import { useSpendingAccount } from '@/hooks/useSpendingAccount'
import { depositsAreOpen } from '@/lib/depositAddresses'
import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import type { AddressKind } from '@/lib/depositKind'
import type { VeilNetworkName } from '@/lib/network'
import { timeLabel } from '@/lib/timeLabel'
import { hasWalletHere } from '@/lib/walletStorage'

const TITLE = 'Deposit addresses'
const WHAT = 'Your own address, with a name tag on it. Give one to each customer or invoice, and see who paid.'
const BACK = { href: '/receive', name: 'Receive' }
/** What is open: the form, or the address with this number. */
type Open = 'new' | { id: string } | null
const SAID_FOR_MS = 6_000

/** Says what came in while the page is open, for a moment and to a screen reader. */
function useArrivals(deposits: Deposits | null, say: (text: string) => void) {
  /** Where the last look at each contract or account ended, by its address. */
  const lookedTo = useRef<Record<string, string>>({})
  useEffect(() => {
    if (!deposits) return
    const before = { ...lookedTo.current }
    for (const [on, readTo] of Object.entries(deposits.readTo)) {
      // Only what comes after the first good look: what is found by that one is on the screen, and is not new.
      if (readTo && (before[on] ? readTo > before[on] : deposits.look === 'good')) lookedTo.current[on] = readTo
    }
    // By its place in the chain. An older payment is not arriving now: its address was read back from a file.
    const fresh = deposits.addresses.flatMap(({ address, cameIn }) =>
      [...cameIn.deposits, ...cameIn.others].filter(({ to, eventId }) => before[to] && eventId > before[to]).map((deposit) => ({ deposit, name: address.name })),
    )
    if (fresh.length === 0) return
    const { deposit, name } = fresh[fresh.length - 1]
    say(fresh.length === 1 ? `${money(deposit.amount, deposit.asset)} came in for ${name}.` : `${fresh.length} payments came in.`)
  }, [deposits, say])
}

/** What to know before giving one away. `kind`: what new ones stand on. `older`: there are some on the wallet's contract too. */
function GoodToKnow({ network, kind, older }: { network: VeilNetworkName; kind: AddressKind; older: boolean }) {
  const { realMoney, comeBack } = DEPOSIT_NETWORKS[network]
  return (
    <section aria-labelledby="deposit-know" className="veil-depo-side">
      <h2 id="deposit-know" className="veil-h3">Good to know</h2>
      <ul>
        {kind === 'account' ? (
          <>
            <li>Each address is your own spending address with a number added. Nobody holds the money in between.</li>
            <li>The money lands in your spending account. You can use it at once.</li>
            <li>Anybody can read your spending address from a deposit address, and see on Stellar what came in.</li>
          </>
        ) : (
          <>
            <li>Each address is your own wallet with a number added. The money goes straight to you, and nobody holds it in between.</li>
            <li>To send or swap what came in, first move it to your spending wallet on Home, with {realMoney ? whatMovingTakes() : 'your passkey'}.</li>
            <li>Anybody can read your wallet’s address from a deposit address, and see on Stellar what came in.</li>
          </>
        )}
        <li>Anybody can pay any amount to any of them. Veil shows what came in, not why.</li>
        {kind === 'account' && (
          <li>
            Some wallets and exchanges may leave the number out. The money still reaches you, but without a name: look for it in{' '}
            <Link href="/activity" className="veil-inline">Activity</Link>.
          </li>
        )}
        {(kind === 'contract' || older) && (
          <li>
            {kind === 'account' && 'You have an address that starts with W. For that one: '}
            {comeBack} After about 7 days Veil can no longer read which address was paid. The money is yours either way.
          </li>
        )}
      </ul>
    </section>
  )
}

function Addresses({ wallet, network }: {
  wallet: string
  network: VeilNetworkName
}) {
  const { kind, setup, again } = useAddressKind(wallet, network)
  const spending = useSpendingAccount(network)
  const deposits = useDeposits(wallet, spending.address ?? null)
  const [open, setOpen] = useState<Open>(() => (isHalfWritten(network, wallet) ? 'new' : null))
  const [made, setMade] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const page = useRef<HTMLDivElement>(null)
  useArrivals(deposits, setSaid)

  useEffect(() => {
    if (!said) return
    const timer = setTimeout(() => setSaid(null), SAID_FOR_MS)
    return () => clearTimeout(timer)
  }, [said])

  /** The button that was pressed is gone: the keyboard goes to the heading of what is there now. */
  const focusHeading = () => setTimeout(() => page.current?.querySelector<HTMLElement>('h2[tabindex]')?.focus(), 0)

  if (!deposits) return <Pending className="w-full" label="Loading" />
  const { list, addresses, unknown, look, lookedAt, waiting, forgotten, listKept, paymentsKept, changed } = deposits
  const none = list.length === 0
  const making = none || open === 'new'
  /** For addresses on the wallet's contract: the network forgets which one was paid. */
  const anyOnContract = kind === 'contract' || list.some((entry) => entry.kind === 'contract')

  /** What stands in the form's place until an address can be made. */
  const wait =
    kind === 'account' ? (
      spendingNotReady(spending, network)
    ) : kind === 'contract' ? null : setup === 'unknown' ? (
      <section className="veil-note grid justify-items-start gap-3" role="status">
        <h2 className="veil-h3">Stellar does not answer</h2>
        <p>Veil has to look up your wallet before it makes an address, or money could go to a place where you cannot use it. It asks again by itself.</p>
        <button type="button" className="veil-btn veil-btn--sm" onClick={again}>Try again</button>
      </section>
    ) : (
      <p role="status" className="veil-text">Looking up your wallet on Stellar…</p>
    )

  return (
    <div ref={page} className="veil-depo__grid">
      <div data-area="main" className="veil-depo__main">
        {!listKept && (
          <p role="alert" className="veil-note vw-notice--warn">
            This browser did not store {none ? 'the change' : 'your list'}. It is gone when you close this page, so save it to a file first.
          </p>
        )}
        {!paymentsKept && (
          <p className="veil-note">
            Veil cannot keep every payment on this device. {anyOnContract ? 'After about 7 days, some may be missing from this list.' : 'The smallest ones are not listed here one by one.'} The money is in your wallet either way.
          </p>
        )}
        {none && <BeforeAfter />}
        {none && network === 'mainnet' && kind === 'contract' && <XlmToMoveIt />}
        {making && wait}
        {making && !wait && (
          <NewAddress
            wallet={wallet}
            network={network}
            spending={kind === 'account' && spending.address && typeof spending.takes === 'object' ? { account: spending.address, can: spending.takes } : null}
            first={none}
            onMade={(address, next) => {
              changed(next)
              setMade(address.id)
              setOpen({ id: address.id })
            }}
            onKindChanged={again}
            onCancel={() => {
              setOpen(null)
              focusHeading()
            }}
          />
        )}
        {none && network === 'mainnet' && <TryFirst />}
        {!none && (
          <section aria-labelledby="deposit-list">
            <header className="veil-depo__head">
              <h2 id="deposit-list" className="veil-h2" tabIndex={-1}>Your addresses</h2>
              {!making && (
                <button
                  type="button"
                  className="veil-btn veil-btn--sm"
                  onClick={() => {
                    setMade(null)
                    setOpen('new')
                    focusHeading()
                  }}
                >
                  New address
                </button>
              )}
            </header>
            {forgotten && (
              <div className="veil-depo__forgotten">
                <p>
                  Veil did not look here for more than 7 days, so it could not read some of that time. Money that came in then is in
                  your wallet, but it may be missing from this list.
                </p>
                <button type="button" className="veil-chip" onClick={deposits.dismiss}>OK</button>
              </div>
            )}
            <AddressList
              wallet={wallet}
              spending={spending.address ?? null}
              setup={setup}
              addresses={addresses}
              open={open !== null && open !== 'new' ? open.id : null}
              made={made}
              onOpen={(id) => setOpen(id === null ? null : { id })}
              onChanged={changed}
              onTakenOff={(_id, next) => {
                changed(next)
                setOpen(null)
                setSaid('Taken off your list. It can still be paid.')
                focusHeading()
              }}
            />
            <div className="veil-depo__look">
              {look === 'failed' ? (
                <p role="alert" className="veil-error">The network did not answer just now. This is what Veil saw before. It will ask again.</p>
              ) : (
                <p className="veil-small">
                  {look === 'first'
                    ? 'Looking for payments…'
                    : `${waiting ? 'Veil looks for new payments while this page is open.' : 'Every address has what it asked for.'} Last look: ${timeLabel(lookedAt!)}.`}
                </p>
              )}
              <button type="button" className="veil-chip" onClick={deposits.lookNow}>Look again</button>
            </div>
          </section>
        )}
        {unknown.length > 0 && (
          <section aria-labelledby="deposit-unknown" className="veil-depo__unknown">
            <h2 id="deposit-unknown" className="veil-h3">Paid to an address that is not on this list</h2>
            <p className="veil-small">You may have taken it off, or made it on another device. The money is yours either way.</p>
            <CameInList deposits={unknown} network={network} />
          </section>
        )}
      </div>
      <div data-area="side" className="veil-depo__side">
        {kind && <GoodToKnow network={network} kind={kind} older={anyOnContract} />}
        <KeepList wallet={wallet} any={!none} onChanged={changed} />
      </div>
      {said && <div role="status" className="veil-toast">{said}</div>}
    </div>
  )
}

/** For a visitor with no wallet in this browser: what it takes, before anything is asked of them. */
function NoWalletYet() {
  return (
    <>
      <section className="veil-note grid justify-items-start gap-3" aria-labelledby="deposit-wallet">
        <h2 id="deposit-wallet" className="veil-h3">You need a Veil wallet for this</h2>
        <p>It takes a passkey and a few seconds, and it is for real money. Then you come back here.</p>
        <Link href="/lock" className="veil-btn">Make a wallet</Link>
      </section>
      <TryFirst />
    </>
  )
}

export default function DepositAddressesPage() {
  const router = useRouter()
  useInactivityLock()
  /** Null until the browser says which network it is on: the server cannot know. */
  const network = useWalletNetwork()
  const open = network !== null && depositsAreOpen(network)
  const wallet = useSessionWallet()
  /** Real money, and no wallet to put it in: the page says what it is for before it asks for one. */
  const visitor = network === 'mainnet' && !wallet && !hasWalletHere()

  useEffect(() => {
    // Where it is closed there is only the way to testnet here, which needs no wallet.
    if (open && !wallet && !visitor) router.replace('/lock')
  }, [router, open, wallet, visitor])

  if (network !== null && !open) {
    return (
      <div className="veil-page veil-depo">
        <PageHeader back={BACK} title={TITLE} lead={WHAT} />
        <BeforeAfter />
        <p className="veil-text">It works on the test network for now, a copy of Stellar for trying things out.</p>
        <TryTestnet />
      </div>
    )
  }
  return (
    <div className="veil-page veil-depo">
      <PageHeader
        back={BACK}
        title={TITLE}
        lead={WHAT}
      />
      {network === 'testnet' && (
        <ul className="veil-facts">
          <li>On the test network</li>
          <li>Test money, no value</li>
        </ul>
      )}
      {network === 'mainnet' && <RealMoneyFacts />}
      {visitor ? (
        <div className="veil-depo__grid">
          <div data-area="main" className="veil-depo__main">
            <BeforeAfter />
            <NoWalletYet />
          </div>
        </div>
      ) : network === null || !wallet ? (
        <Pending className="w-full" label="Loading" />
      ) : (
        <Addresses wallet={wallet} network={network} />
      )}
    </div>
  )
}
