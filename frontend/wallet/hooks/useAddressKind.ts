import { kindOfNew, type AddressKind } from '@/lib/depositKind'
import type { VeilNetworkName } from '@/lib/network'
import type { WalletSetup } from '@/lib/walletSetup'

import { useReadWalletSetup } from './useWalletSetup'

/** Which kind of address `wallet` gets now (lib/depositKind.ts), and how it is set up. `kind` is null until that is known. */
export function useAddressKind(wallet: string | null, network: VeilNetworkName | null): {
  kind: AddressKind | null
  setup: WalletSetup | 'reading'
  again: () => void
} {
  const { setup, again } = useReadWalletSetup(network ? wallet : null)
  return { kind: network ? kindOfNew(network, setup) : null, setup, again }
}
