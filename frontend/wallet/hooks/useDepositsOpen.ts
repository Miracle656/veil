import { useSyncExternalStore } from 'react'

import { depositsAreOpen } from '@/lib/depositAddresses'
import { DEPOSITS_ON_MAINNET, onDepositsTry } from '@/lib/depositsOpen'
import type { VeilNetworkName } from '@/lib/network'

/**
 * Whether deposit addresses work on `network` in this browser, also after the
 * trial ended in another tab. Null while that is not known: for no network, and
 * on the server for mainnet, where the answer is the browser's own.
 */
export function useDepositsOpen(network: VeilNetworkName | null): boolean | null {
  return useSyncExternalStore(
    onDepositsTry,
    () => (network === null ? null : depositsAreOpen(network)),
    () => (network === null || (network === 'mainnet' && !DEPOSITS_ON_MAINNET) ? null : true),
  )
}
