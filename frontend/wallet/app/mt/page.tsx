/** A money link with test money, /mt#<code>. The screen is that of app/m. */
import { ClaimScreen } from '@/components/claim/ClaimScreen'
import { previewOf } from '@/components/claim/preview'

export const metadata = previewOf('testnet')

export default function TestMoneyLinkPage() {
  return <ClaimScreen />
}
