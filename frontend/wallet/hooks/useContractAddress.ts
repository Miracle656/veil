import { ANOTHER_PASSKEY_MESSAGE } from '@/lib/walletDeployment'
import { getNetworkName } from '@/lib/network'
import type { WalletSetup } from '@/lib/walletSetup'

import { useWalletSetup } from './useWalletSetup'

/** What stands in the contract address's place while it is not shown. */
export const NOT_SHOWN: Readonly<Record<Exclude<WalletSetup, 'this-website'> | 'reading', string>> = {
  reading: 'Checking your wallet on Stellar…',
  'not-set-up': 'Your contract address is not ready yet. Receive with your spending address.',
  'android-app':
    'This wallet was set up by the Android app, which shows its contract address. Here, receive with your spending address.',
  'another-passkey': ANOTHER_PASSKEY_MESSAGE,
  'other-settings':
    "Do not send money to this wallet's contract address. Receive with your spending address instead.",
  unknown: 'Veil could not read your wallet on Stellar just now. Receive with your spending address.',
}

/**
 * Whether Receive and "Wallet created" can show the wallet's contract address,
 * and the line for its place when they cannot. They can once the wallet has been
 * read on Stellar, set up for this website (lib/walletSetup.ts). On testnet also
 * when nothing is there yet: this website sets it up when that is needed.
 */
export function useContractAddress(address: string | null): { show: boolean; line: string } {
  const setup = useWalletSetup(address)
  return setup === 'this-website' || (setup === 'not-set-up' && getNetworkName() === 'testnet') ? { show: true, line: '' } : { show: false, line: NOT_SHOWN[setup] }
}
