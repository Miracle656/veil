'use client'

/**
 * What stands in the form's place while an address on the spending account (M…)
 * cannot be made: this browser has no key for the account, or the account is not
 * open on Stellar, and a payment to it would be refused. Each with the way on.
 */
import { useState, type ReactNode } from 'react'
import Link from 'next/link'

import type { SpendingAccount } from '@/hooks/useSpendingAccount'
import { hasNoPasskeyHere } from '@/lib/feePayer'
import type { VeilNetworkName } from '@/lib/network'
import { fillTestAccount } from '@/lib/testMoney'

function Note({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="veil-note grid justify-items-start gap-3" role="status">
      <h2 className="veil-h3">{title}</h2>
      {children}
    </section>
  )
}

/** Null when the account is ready for an address, and the form can be shown. */
export function spendingNotReady(spending: SpendingAccount, network: VeilNetworkName): ReactNode {
  if (spending.address === undefined) return <p role="status" className="veil-text">Looking for your spending account…</p>
  if (!spending.address || !spending.hasKey) return hasNoPasskeyHere() ? <NoWords /> : <NoKey spending={spending} />
  if (spending.takes === 'reading') return <p role="status" className="veil-text">Checking your spending account on Stellar…</p>
  if (spending.takes === 'unknown') {
    return (
      <Note title="Stellar does not answer">
        <p>Veil could not check your spending account just now, so it makes no new address yet.</p>
        <button type="button" className="veil-btn veil-btn--sm" onClick={spending.again}>Try again</button>
      </Note>
    )
  }
  return spending.takes.open ? null : <NotOpen spending={spending} network={network} />
}

/** A wallet that came back with its 12 words has no passkey to ask for. */
function NoWords() {
  return (
    <Note title="Open your spending account first">
      <p>The money lands in your spending account, and this browser does not have its key right now. Your 12 words bring it back.</p>
      <Link href="/recover" className="veil-btn veil-btn--sm">Type my 12 words</Link>
    </Note>
  )
}

function NoKey({ spending }: { spending: SpendingAccount }) {
  const [is, setIs] = useState<'ready' | 'asking' | 'failed'>('ready')
  const go = async () => {
    setIs('asking')
    setIs((await spending.open()) ? 'ready' : 'failed')
  }
  return (
    <Note title="Open your spending account first">
      <p>The money lands in your spending account, and this browser does not have its key right now. Your passkey brings it back.</p>
      <button type="button" className="veil-btn veil-btn--sm" onClick={() => void go()} disabled={is === 'asking'}>
        {is === 'asking' ? 'Waiting for your passkey…' : 'Use my passkey'}
      </button>
      {is === 'failed' && (
        <p role="alert" className="veil-error">
          Your passkey did not bring it back. <Link href="/dashboard" className="veil-inline">Open Home</Link>, which says what to do.
        </p>
      )}
    </Note>
  )
}

function NotOpen({ spending, network }: { spending: SpendingAccount; network: VeilNetworkName }) {
  const [filling, setFilling] = useState(false)
  if (network === 'mainnet') {
    return (
      <Note title="Your spending account is not open yet">
        <p>
          Money that comes in here lands in your spending account, and Stellar opens that with its first XLM. Send it about 2 XLM. Up to
          1.5 of that is locked there once you add USDC: still yours, but you cannot spend it.
        </p>
        <div className="flex flex-wrap gap-2">
          <Link href="/receive" className="veil-btn veil-btn--sm">Show my spending address</Link>
          <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={spending.again}>Look again</button>
        </div>
      </Note>
    )
  }
  const fill = async () => {
    setFilling(true)
    await fillTestAccount(spending.address!)
    setFilling(false)
    spending.again()
  }
  return (
    <Note title="Your spending account is not open yet">
      <p>Money that comes in here lands in your spending account. On the test network, some test money opens it. It costs nothing.</p>
      <button type="button" className="veil-btn veil-btn--sm" onClick={() => void fill()} disabled={filling}>
        {filling ? 'Getting it…' : 'Get test money'}
      </button>
    </Note>
  )
}
