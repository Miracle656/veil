'use client'

/** What the owner's page (app/receive/addresses) says on mainnet alone: that the money is real, what moving it on takes, and the way to try it with test money. */
import { useEffect, useState } from 'react'

import { TryTestnet } from '@/components/defi/TryTestnet'
import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import { hasNoPasskeyHere, peekFeePayerAddress } from '@/lib/feePayer'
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

/** What approves moving on what came in, and what it takes. A wallet that was opened with its 12 words has no passkey here. */
export const whatMovingTakes = () =>
  `${hasNoPasskeyHere() ? 'your 12 words' : 'your passkey'} and a little XLM in your spending account, usually less than 0.05\u00A0XLM`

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

/** Beside real money, a way to see all of it work without any: before the first address is made, and for a visitor with no wallet. */
export function TryFirst() {
  return (
    <section aria-labelledby="deposit-try" className="veil-depo-try">
      <h2 id="deposit-try" className="veil-h3">See it work first</h2>
      <p className="veil-small">Make an address on Stellar’s test network and watch it get paid. It costs nothing.</p>
      <TryTestnet beside />
    </section>
  )
}
