'use client'

/** What the owner's page (app/receive/addresses) says on mainnet alone: that the money is real, what moving it on takes, and the way out of the trial. */
import { useEffect, useState } from 'react'

import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import { DEPOSITS_ON_MAINNET, stopDepositsTry } from '@/lib/depositsOpen'
import { peekFeePayerAddress } from '@/lib/feePayer'
import { readSpendingFunds } from '@/lib/yield/spending'

export function RealMoneyFacts() {
  return (
    <ul className="veil-facts">
      <li>On mainnet</li>
      <li>Real money</li>
      <li>New, so begin with a small amount</li>
    </ul>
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
      Your spending account has less than {DEPOSIT_NETWORKS.mainnet.room} XLM to spend. Money can come in without it, but to move that money on you need your passkey and a little XLM there. Add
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
