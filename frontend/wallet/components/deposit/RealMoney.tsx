'use client'

/** What the owner's page (app/receive/addresses) says on mainnet alone: that the money is real, what moving it on takes, and the way out of the trial. */
import { useEffect, useState } from 'react'
import Link from 'next/link'

import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import { DEPOSITS_ON_MAINNET, stopDepositsTry } from '@/lib/depositsOpen'
import { hasNoPasskeyHere, peekFeePayerAddress } from '@/lib/feePayer'
import { readSpendingFunds } from '@/lib/yield/spending'

import { GoToMainnet } from './SendTo'

export function RealMoneyFacts() {
  return (
    <ul className="veil-facts">
      <li>On mainnet</li>
      <li>Real money</li>
      <li>New, so begin with a small amount</li>
      {!DEPOSITS_ON_MAINNET && <li>A trial, in this browser only</li>}
    </ul>
  )
}

/** What approves moving on what came in, and what it takes. A wallet that was opened with its 12 words has no passkey here. */
export const whatMovingTakes = () =>
  `${hasNoPasskeyHere() ? 'your 12 words' : 'your passkey'} and a little XLM in your spending account, usually less than 0.05\u00A0XLM`

/** Where a wallet is not on Stellar yet: what puts it there, what that costs, and where. */
export function HowToSetUp() {
  return (
    <div className="veil-note mt-5 grid justify-items-start gap-3">
      <p>
        Deposit addresses need a wallet that is on Stellar. Yours is put there the first time that is needed. Adding a second passkey in Settings does it now,
        and usually costs less than 0.2 XLM from your spending account. Then come back here.
      </p>
      <Link href="/settings/passkeys" className="veil-btn veil-btn--sm">Go to Passkeys</Link>
    </div>
  )
}

/** On the test network, in a browser that is in the trial: real money is one press away, and this page is not it. */
export function TrialIsOnMainnet() {
  return (
    <div className="veil-note mt-5 grid justify-items-start gap-3" role="status">
      <p>
        <strong>The trial with real money is on, but your wallet is on the test network.</strong> An address that you make here is for test money. To try it with
        real money, go to mainnet.
      </p>
      <GoToMainnet page="/receive/addresses" />
    </div>
  )
}

/** Before the first address is made, when the spending account has no XLM to move the money on with. Nothing while that is not known. */
export function XlmToMoveIt() {
  const [lacks, setLacks] = useState(false)
  useEffect(() => {
    const spending = peekFeePayerAddress()
    if (!spending) return
    let here = true
    void readSpendingFunds(spending).then(
      (funds) => { if (here) setLacks((funds?.xlm ?? 0n) < BigInt(Math.round(DEPOSIT_NETWORKS.mainnet.room * 10_000_000))) },
      () => {},
    )
    return () => { here = false }
  }, [])
  if (!lacks) return null
  return (
    <p className="veil-note" role="status">
      Your spending account has less than {DEPOSIT_NETWORKS.mainnet.room} XLM to spend. Money can come in without it, but to move that money on you need {hasNoPasskeyHere() ? 'your 12 words' : 'your passkey'} and a little XLM there. Add
      some XLM to your spending account first.
    </p>
  )
}

/** While deposit addresses are closed to the public on mainnet, and open in this browser. */
export function Trial() {
  if (DEPOSITS_ON_MAINNET) return null
  return (
    <section aria-labelledby="deposit-trial" className="veil-depo-trial">
      <h2 id="deposit-trial" className="veil-h3">You are trying this out</h2>
      <p className="veil-small">
        Deposit addresses are not open on mainnet yet, only in this browser. A pay link for mainnet opens only where the trial is on too. For anybody else it
        says not to pay. If you stop, your list stays in this browser.
      </p>
      <button type="button" className="veil-chip" onClick={stopDepositsTry}>Stop the trial</button>
    </section>
  )
}
