'use client'

/**
 * Deposit addresses: one for each customer or invoice, all paying this wallet
 * (lib/depositAddresses.ts), and what came in to each (hooks/useDeposits.ts).
 * With none yet, making the first is the page's one block of colour. After
 * that it is the address that is open, or a new one, and never both.
 *
 * Making an address asks no passkey, as nothing is signed or sent. It works on
 * the test network for now: lib/depositsOpen.ts decides.
 */
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { TryTestnet } from '@/components/defi/TryTestnet'
import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { AddressList } from '@/components/deposit/AddressList'
import { KeepList } from '@/components/deposit/KeepList'
import { NewAddress } from '@/components/deposit/NewAddress'
import { CameInList } from '@/components/deposit/OpenAddress'
import { money } from '@/components/deposit/words'
import { PageHeader, Pending } from '@/components/ui/primitives'
import { useContractAddress } from '@/hooks/useContractAddress'
import { useDeposits, type Deposits } from '@/hooks/useDeposits'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { useSessionWallet } from '@/hooks/useSessionWallet'
import { depositsAreOpen } from '@/lib/depositAddresses'
import type { VeilNetworkName } from '@/lib/network'
import { timeLabel } from '@/lib/timeLabel'

const TITLE = 'Deposit addresses'
const BACK = { href: '/receive', name: 'Receive' }
/** What is open: the form, or the address with this number. */
type Open = 'new' | { id: string } | null
/** How many payments to numbers that are not on the list are shown. */
const UNKNOWN_SHOWN = 5
const SAID_FOR_MS = 6_000

/** Says what came in while the page is open, for a moment and to a screen reader. */
function useArrivals(deposits: Deposits | null, say: (text: string) => void) {
  const known = useRef<Set<string> | null>(null)
  useEffect(() => {
    // Only what comes after the first look: what is found by that one is on the screen, and is not new.
    if (!deposits || deposits.look === 'first') return
    const all = deposits.addresses.flatMap(({ address, cameIn }) =>
      [...cameIn.deposits, ...cameIn.others].map((deposit) => ({ deposit, name: address.name })),
    )
    const before = known.current
    known.current = new Set(all.map(({ deposit }) => deposit.eventId))
    const fresh = before && all.filter(({ deposit }) => !before.has(deposit.eventId))
    if (!fresh || fresh.length === 0) return
    const { deposit, name } = fresh[fresh.length - 1]
    say(fresh.length === 1 ? `${money(deposit.amount, deposit.asset)} came in for ${name}.` : `${fresh.length} payments came in.`)
  }, [deposits, say])
}

/** What to know before giving one away. */
function GoodToKnow() {
  return (
    <section aria-labelledby="deposit-know" className="veil-depo-side">
      <h2 id="deposit-know" className="veil-h3">Good to know</h2>
      <ul>
        <li>The money goes straight to your own wallet. Nobody holds it in between.</li>
        <li>Anybody can read your wallet’s address from a deposit address, and see on Stellar what came in.</li>
        <li>Anybody can pay any amount to any of them. Veil shows what came in, not why.</li>
        <li>Open this page or Home at least once a week. After about 7 days the network forgets which address was paid. The money is yours either way.</li>
      </ul>
    </section>
  )
}

function Addresses({ wallet, network }: { wallet: string; network: VeilNetworkName }) {
  const deposits = useDeposits(wallet)
  const [open, setOpen] = useState<Open>(null)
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
  const { list, addresses, unknown, look, lookedAt, waiting, forgotten, kept, changed } = deposits
  const none = list.length === 0
  const making = none || open === 'new'

  return (
    <div ref={page} className="veil-depo__grid">
      <div data-area="main" className="veil-depo__main">
        {!kept && (
          <p role="alert" className="veil-note vw-notice--warn">
            This browser did not store {none ? 'the change' : 'your list'}. It is gone when you close this page, so save it to a file first.
          </p>
        )}
        {making && (
          <NewAddress
            wallet={wallet}
            network={network}
            first={none}
            onMade={(address, next) => {
              changed(next)
              setMade(address.id)
              setOpen({ id: address.id })
            }}
            onCancel={() => {
              setOpen(null)
              focusHeading()
            }}
          />
        )}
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
                  Veil did not look here for more than 7 days, and the network has forgotten some of that time. Money that came in
                  then is in your wallet, but it may be missing from this list.
                </p>
                <button type="button" className="veil-chip" onClick={deposits.dismiss}>OK</button>
              </div>
            )}
            <AddressList
              wallet={wallet}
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
            <p className="veil-small">You may have taken it off, or made it on another device. The money is in your wallet.</p>
            <CameInList deposits={unknown.slice(-UNKNOWN_SHOWN)} />
            {unknown.length > UNKNOWN_SHOWN && <p className="veil-small">And {unknown.length - UNKNOWN_SHOWN} before these.</p>}
          </section>
        )}
      </div>
      <div data-area="side" className="veil-depo__side">
        <GoodToKnow />
        <KeepList wallet={wallet} any={!none} onChanged={changed} />
      </div>
      {said && <div role="status" className="veil-toast">{said}</div>}
    </div>
  )
}

export default function DepositAddressesPage() {
  const router = useRouter()
  useInactivityLock()
  /** Null until the browser says which network it is on: the server cannot know. */
  const network = useWalletNetwork()
  const open = network !== null && depositsAreOpen(network)
  const wallet = useSessionWallet()
  const contract = useContractAddress(wallet)

  useEffect(() => {
    // Where it is closed there is only the way to testnet here, which needs no wallet.
    if (open && !wallet) router.replace('/lock')
  }, [router, open, wallet])

  if (network !== null && !open) {
    return (
      <div className="veil-page veil-depo">
        <PageHeader back={BACK} title={TITLE} lead="Deposit addresses work on the test network for now. That is a copy of Stellar for trying things out." />
        <TryTestnet />
      </div>
    )
  }
  return (
    <div className="veil-page veil-depo">
      <PageHeader
        back={BACK}
        title={TITLE}
        lead="Give each customer or invoice its own address: all of them pay your wallet, and you see which one was paid."
      />
      {network === 'testnet' && (
        <ul className="veil-facts">
          <li>On the test network</li>
          <li>Test money, no value</li>
        </ul>
      )}
      {network === null || !wallet ? (
        <Pending className="w-full" label="Loading" />
      ) : contract.show ? (
        <Addresses wallet={wallet} network={network} />
      ) : (
        <p role="status" className="veil-text">{contract.line}</p>
      )}
    </div>
  )
}
