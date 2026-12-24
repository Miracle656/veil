/**
 * An address that has all it asked for: how much, that it is paid, who paid and
 * when, and the transaction. Nothing on it can be paid with: whoever sees a QR
 * or a link here could pay twice. `children` is what the owner may do about it.
 */
import { useId, type CSSProperties, type ReactNode } from 'react'
import Link from 'next/link'

import { shortAddress } from '@/components/defi/screen'
import type { DepositAddress } from '@/lib/depositAddresses'
import { onlyMovedElsewhere } from '@/lib/depositKind'
import { keyMayBeLostText } from '@/lib/feePayer'
import type { CameIn } from '@/lib/muxedDeposits'
import { getNetworkName } from '@/lib/network'
import type { WalletSetup } from '@/lib/walletSetup'

import { CameInList } from './CameInList'
import { figure, money } from './words'

/** For what is in the wallet's own address, when this website can move it out. */
export const MoveIt = () => (
  <p className="veil-text">It came in to your wallet’s own address. To use it, move it to your spending account on <Link href="/dashboard" className="veil-inline">Home</Link>.</p>
)

/** Where the money went, which says what the owner can do with it. Null while that is being looked up. */
function WhereItWent({ address, spending, setup }: { address: DepositAddress; spending: string | null; setup: WalletSetup | 'reading' }) {
  if (address.kind === 'account') {
    if (spending === null) return null
    if (spending !== address.on) {
      return (
        <p className="veil-text">
          It came in to another spending account, <span className="veil-mono">{shortAddress(address.on)}</span>, and not to the one that this browser has now.
        </p>
      )
    }
    const mayBeLost = getNetworkName() === 'mainnet' ? keyMayBeLostText() : null
    return (
      <>
        <p className="veil-text">It came in to your spending account.</p>
        {mayBeLost && <p role="note" className="veil-error">{mayBeLost}</p>}
      </>
    )
  }
  const only = onlyMovedElsewhere(setup)
  if (only) return <p><strong>{only}</strong></p>
  if (setup === 'reading') return null
  if (setup !== 'unknown') return <MoveIt />
  return <p className="veil-text">Stellar does not answer just now, so Veil does not know yet whether this website can move it.</p>
}

export function Receipt({ address, cameIn, spending, setup, children }: {
  address: DepositAddress & { asset: NonNullable<DepositAddress['asset']>; amount: bigint }
  cameIn: CameIn
  spending: string | null
  setup: WalletSetup | 'reading'
  children?: ReactNode
}) {
  const id = useId()
  const came = cameIn.totals[address.asset] ?? 0n
  const said = figure(came)
  return (
    <section aria-labelledby={id} className="veil-depo-paid" style={{ '--chars': said.length } as CSSProperties}>
      {/* The keyboard is taken here when the button it was on goes (OpenAddress). */}
      <h3 id={id} className="veil-h2" tabIndex={-1}>Paid</h3>
      <p className="veil-form__said">
        {said} <span>{address.asset}</span>
      </p>
      {came > address.amount && <p className="veil-text">That is {money(came - address.amount, address.asset)} more than you asked for.</p>}
      <CameInList deposits={cameIn.deposits} network={getNetworkName()} all summed dated />
      {address.note && <p className="veil-text">Your words to the payer: <q dir="auto">{address.note}</q></p>}
      <WhereItWent address={address} spending={spending} setup={setup} />
      {children}
    </section>
  )
}
