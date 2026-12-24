import { useSyncExternalStore } from 'react'

import { walletSession } from '@/lib/walletStorage'

const never = () => () => {}

/**
 * The C… address of the unlocked wallet, from the first render on. Null while
 * locked, and on the server, which cannot know it.
 */
export function useSessionWallet(): string | null {
  return useSyncExternalStore(never, () => walletSession.getItem('invisible_wallet_address'), () => null)
}
