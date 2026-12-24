'use client'

/**
 * Testnet/mainnet switch.
 *
 * The deployed wallet used to be pinned to whatever `NEXT_PUBLIC_NETWORK` was
 * set at build time, so the live site could only ever talk to one chain. This
 * lets a visitor move between them without a redeploy.
 *
 * Mainnet is offered only when this deployment can actually reach a mainnet
 * Soroban RPC. Rendering an enabled control that fails on first use would be
 * worse than rendering a disabled one that says why.
 */
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import { useMainnetReady } from '@/hooks/useMainnetReady'
import { isTestnetScreen } from '@/lib/defiPaths'
import {
  NETWORK_NOT_KEPT_MESSAGE,
  getNetworkName,
  setActiveNetwork,
  type VeilNetworkName,
} from '@/lib/network'

const OPTIONS: { name: VeilNetworkName; label: string }[] = [
  { name: 'testnet', label: 'Testnet' },
  { name: 'mainnet', label: 'Mainnet' },
]

export function NetworkSwitcher({ className = '' }: { className?: string }) {
  // The active network comes from localStorage, which the server cannot see.
  // Rendering it before mount would produce different server and client HTML.
  const [mounted, setMounted] = useState(false)
  const mainnetReady = useMainnetReady()
  const [switching, setSwitching] = useState<VeilNetworkName | null>(null)
  const [failed, setFailed] = useState(false)
  const router = useRouter()
  const pathname = usePathname()

  useEffect(() => setMounted(true), [])

  if (!mounted) {
    // Reserve the same height so the sidebar does not jump on hydration.
    return <div className={`h-10 ${className}`} aria-hidden="true" />
  }

  // A screen that is on testnet by itself, with the wallet on mainnet: the switch names the screen's.
  const onItsOwn = getNetworkName() === 'mainnet' && isTestnetScreen(pathname ?? '')
  const active = onItsOwn ? 'testnet' : getNetworkName()

  return (
    <div className={`veil-network ${className}`}>
      <div role="radiogroup" aria-label="Stellar network" className="veil-seg veil-seg--wide">
        {OPTIONS.map((option) => {
          const isActive = option.name === active
          const disabled = option.name === 'mainnet' && !mainnetReady
          return (
            <button
              key={option.name}
              type="button"
              role="radio"
              aria-checked={isActive}
              disabled={disabled || switching !== null}
              title={
                disabled
                  ? 'This deployment has no mainnet Soroban RPC configured (MAINNET_RPC_URL).'
                  : undefined
              }
              onClick={() => {
                if (isActive) return
                // The wallet is on mainnet already. Only this screen is not.
                if (onItsOwn) return router.push('/dashboard')
                setSwitching(option.name)
                // Reloads the page on success; nothing after this runs.
                if (setActiveNetwork(option.name)) return
                setSwitching(null)
                setFailed(true)
              }}
            >
              {switching === option.name ? 'Switching…' : option.label}
            </button>
          )
        })}
      </div>
      {onItsOwn && <p className="veil-hint">This page is always on testnet.</p>}
      {failed && <p role="alert" className="veil-error">{NETWORK_NOT_KEPT_MESSAGE}</p>}
    </div>
  )
}
