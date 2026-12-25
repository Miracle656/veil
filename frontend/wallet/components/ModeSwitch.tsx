'use client'

/**
 * The Basic | DeFi switch at the top of the wallet: a small pill, in the fixed
 * header on a phone and floating at the top of the page on a wider screen.
 *
 * The highlighted half is drawn by CSS from the `data-wallet-mode` attribute on
 * <html> (lib/walletMode.ts), so it is right from first paint. React only
 * supplies `aria-pressed`, which follows a moment later on hydration.
 */
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useSyncExternalStore } from 'react'

import { isDefiScreen } from '@/components/navItems'
import { isDefiOnly } from '@/lib/defiPaths'
import {
  getWalletMode,
  requestWalletMode,
  showDefi,
  subscribeWalletMode,
  type WalletMode,
} from '@/lib/walletMode'

/** The server and the hydrating client both report Basic, so they agree. */
export function useWalletMode(): WalletMode {
  return useSyncExternalStore(subscribeWalletMode, getWalletMode, () => 'basic')
}

export function ModeSwitch({ className = '' }: { className?: string }) {
  const mode = useWalletMode()
  const router = useRouter()
  const pathname = usePathname() ?? ''
  const leavesForHome = isDefiScreen(pathname)

  // Reached from a page in Basic: the switch and the menu follow the page (lib/walletMode.ts).
  useEffect(() => {
    if (isDefiOnly(pathname)) showDefi()
  }, [pathname])

  useEffect(() => {
    if (leavesForHome) router.prefetch('/dashboard')
  }, [leavesForHome, router])

  // The change happens under the splash (components/ModeSplash.tsx), which
  // says what the new mode holds.
  const choose = (next: WalletMode) => {
    if (next === getWalletMode()) return
    requestWalletMode(next, () => {
      // A DeFi screen belongs to DeFi mode, so leaving DeFi from one goes home.
      if (next !== 'basic' || !leavesForHome) return
      router.push('/dashboard')
      return '/dashboard'
    })
  }

  return (
    <div role="group" aria-label="Wallet mode" data-tour="mode-switch" className={`veil-mode-switch ${className}`}>
      <span className="veil-mode-switch__thumb" aria-hidden="true" />
      <button
        type="button"
        className="veil-mode-switch__opt veil-mode-switch__opt--basic"
        aria-pressed={mode === 'basic'}
        onClick={() => choose('basic')}
      >
        Basic
      </button>
      <button
        type="button"
        className="veil-mode-switch__opt veil-mode-switch__opt--defi"
        aria-pressed={mode === 'defi'}
        onClick={() => choose('defi')}
      >
        DeFi
      </button>
    </div>
  )
}
