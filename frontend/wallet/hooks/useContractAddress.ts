import { useEffect, useState } from 'react'

import { getNetworkName } from '@/lib/network'
import { ANOTHER_PASSKEY_MESSAGE, getWalletSetup } from '@/lib/walletDeployment'
import type { WalletSetup } from '@/lib/walletSetup'

/** What stands in the contract address's place while it is not shown. */
export const NOT_SHOWN: Readonly<Record<Exclude<WalletSetup, 'this-website'> | 'reading', string>> = {
  reading: 'Checking your wallet on Stellar…',
  'not-set-up': 'Your contract address is not ready yet. Receive with your spending address.',
  'android-app':
    'This wallet was made in the Android app, which shows its contract address. Here, receive with your spending address.',
  'another-passkey': ANOTHER_PASSKEY_MESSAGE,
  'other-settings':
    "Do not send money to this wallet's contract address. Receive with your spending address instead.",
  unknown: 'Veil could not read your wallet on Stellar just now. Receive with your spending address.',
}

/**
 * Whether Receive and "Wallet created" can show the wallet's contract address,
 * and the line for its place when they cannot. On testnet it always can. On mainnet it can once the wallet
 * has been read there, set up for this website (lib/walletSetup.ts).
 */
export function useContractAddress(address: string | null): { show: boolean; line: string } {
  const mainnet = getNetworkName() === 'mainnet'
  // Kept with the address it is about, so that one wallet's answer is never used for another.
  const [read, setRead] = useState<{ address: string; setup: WalletSetup } | null>(null)

  useEffect(() => {
    if (!address || !mainnet) return
    let active = true
    void getWalletSetup(address).then((setup) => {
      if (active) setRead({ address, setup })
    })
    return () => { active = false }
  }, [address, mainnet])

  if (!mainnet) return { show: true, line: '' }
  const setup = address && read?.address === address ? read.setup : 'reading'
  return setup === 'this-website' ? { show: true, line: '' } : { show: false, line: NOT_SHOWN[setup] }
}
