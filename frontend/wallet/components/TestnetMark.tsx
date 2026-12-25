'use client'

/**
 * "Testnet", at the top of every page while the wallet is on testnet, so nobody
 * takes test money for real. Pressing it goes back to mainnet, on the same page.
 * Not on the screens that carry the network switch at the top themselves, and
 * nothing at all on mainnet, but for a screen that is on testnet by itself: app/styles/shell.css places it.
 */
import { usePathname } from 'next/navigation'

import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { useMainnetReady } from '@/hooks/useMainnetReady'
import { isTestnetScreen } from '@/lib/defiPaths'
import { setActiveNetwork } from '@/lib/network'

export function TestnetMark() {
  const network = useWalletNetwork()
  const onTestnet = network === 'testnet'
  const testnetScreen = isTestnetScreen(usePathname() ?? '')
  const ready = useMainnetReady(onTestnet)
  // A screen that is on testnet by itself says so too. The wallet is on mainnet already, so there is no way back to offer.
  if (network === null || (!onTestnet && !testnetScreen)) return null
  return (
    <p className="veil-testnet">
      {onTestnet && ready ? (
        <button type="button" data-tour="testnet-mark" onClick={() => setActiveNetwork('mainnet')}>
          <strong>Testnet</strong> <span>Back to mainnet</span>
        </button>
      ) : (
        <strong>Testnet</strong>
      )}
    </p>
  )
}
