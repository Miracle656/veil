import Link from 'next/link'

import { useWalletSetup } from '@/hooks/useWalletSetup'
import { usedElsewhere } from '@/lib/depositKind'
import { formatTxAmount } from '@/lib/formatTxAmount'
import type { IssuedWalletAsset } from '@/lib/moveFromWallet'
import { howItIsApproved } from '@/lib/phraseSigner'

/**
 * Money in the wallet's own address (C…), on a page that pays from the spending
 * account (G…). The button is there only when this website can make the move. When
 * it cannot, one sentence says where the money is and what opens it.
 */
export function HeldInWallet({ asset, wallet, to, moving, error, onMove }: {
  asset: IssuedWalletAsset
  wallet: string
  /** Ends "Move it to your spending account to …". */
  to: string
  moving: boolean
  error: string | null
  onMove: () => void
}) {
  const setup = useWalletSetup(wallet)
  if (setup === 'reading') return null
  const amount = `${formatTxAmount(asset.balance)} ${asset.code}`
  const elsewhere = usedElsewhere(amount, setup)
  return (
    <div role="note" className="veil-note grid justify-items-start gap-3">
      {elsewhere ? <p>{elsewhere}</p> : (
        <p>
          {amount} is in your wallet’s own address.{' '}
          {setup === 'this-website' && `Move it to your spending account to ${to}. ${howItIsApproved()}`}
          {setup === 'not-set-up' && <>To {to}, first move it to your spending account on <Link href="/dashboard" className="veil-inline">Home</Link>.</>}
          {setup === 'unknown' && 'Stellar does not answer just now, so Veil does not know yet whether this website can move it.'}
        </p>
      )}
      {error && <p role="alert" className="veil-error">{error}</p>}
      {setup === 'this-website' && (
        <button type="button" className="veil-btn veil-btn--sm" onClick={onMove} disabled={moving}>
          {moving ? 'Moving…' : `Move ${amount}`}
        </button>
      )}
    </div>
  )
}
