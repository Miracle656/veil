'use client'

/**
 * "Testnet", at the top of every page while the wallet is on testnet, so nobody
 * takes test money for real. Pressing it goes back to mainnet, on the same page.
 * Not on the screens that carry the network switch at the top themselves, and
 * nothing at all on mainnet: app/styles/shell.css places it.
 */
import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { useMainnetReady } from '@/hooks/useMainnetReady'
import { setActiveNetwork } from '@/lib/network'

export function TestnetMark() {
  const onTestnet = useWalletNetwork() === 'testnet'
  const ready = useMainnetReady(onTestnet)
  if (!onTestnet) return null
  return (
    <p className="veil-testnet">
      {ready ? (
        <button type="button" data-tour="testnet-mark" onClick={() => setActiveNetwork('mainnet')}>
          <strong>Testnet</strong> <span>Back to mainnet</span>
        </button>
      ) : (
        <strong>Testnet</strong>
      )}
    </p>
  )
}
