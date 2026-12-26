/** A money link with real money, /m#<code> (lib/linkCode.ts). For whoever was sent one, who needs no wallet yet: so it stands outside the menu. */
import { ClaimScreen } from '@/components/claim/ClaimScreen'
import { previewOf } from '@/components/claim/preview'

export const metadata = previewOf('mainnet')

export default function MoneyLinkPage() {
  return <ClaimScreen />
}
