/**
 * Basic or DeFi: how much of the wallet is on show.
 *
 * Basic is the wallet as it has always been. DeFi adds its tools (perps,
 * cross-chain deposits, liquidity pools, yield, agent limits) to the menu and
 * the home screen. The choice locks nothing and moves no money: it only decides
 * what is offered, and every DeFi screen stays reachable by its link.
 *
 * Like the sidebar width (lib/sidebarState.ts), the choice lives in two
 * places: localStorage, so it survives a reload, and a
 * `data-wallet-mode="defi"` attribute on <html>, which is what the CSS reads.
 * The root layout's inline script copies the stored choice onto <html> before
 * first paint, so the DeFi links never flash in or out as a page loads.
 */

import { DEFI_ONLY } from './defiPaths'

export type WalletMode = 'basic' | 'defi'

export const WALLET_MODE_STORAGE_KEY = 'veil_wallet_mode'
export const WALLET_MODE_CHANGE_EVENT = 'veil-wallet-mode-change'
/** Sent once a change made with the switch is done and its splash has gone. */
export const WALLET_MODE_SETTLED_EVENT = 'veil-wallet-mode-settled'

/**
 * Run before first paint; see app/layout.tsx. Kept here beside the key it reads.
 * Whoever opens a DeFi screen by a link is shown the wallet in DeFi, so that the
 * switch and the menu agree with the page. The stored choice stays as it was.
 */
export const WALLET_MODE_BOOT_SCRIPT = `if(localStorage.getItem('${WALLET_MODE_STORAGE_KEY}')==='defi'||${DEFI_ONLY}.test(location.pathname))document.documentElement.setAttribute('data-wallet-mode','defi');`

function applyAttribute(mode: WalletMode) {
  if (mode === 'defi') document.documentElement.setAttribute('data-wallet-mode', 'defi')
  else document.documentElement.removeAttribute('data-wallet-mode')
}

export function getWalletMode(): WalletMode {
  return document.documentElement.getAttribute('data-wallet-mode') === 'defi' ? 'defi' : 'basic'
}

/** Shows the wallet in DeFi, for as long as this page is loaded, without storing it as a choice. */
export function showDefi(): void {
  if (getWalletMode() === 'defi') return
  applyAttribute('defi')
  window.dispatchEvent(new Event(WALLET_MODE_CHANGE_EVENT))
}

export function setWalletMode(mode: WalletMode): void {
  applyAttribute(mode)
  try {
    if (mode === 'defi') localStorage.setItem(WALLET_MODE_STORAGE_KEY, 'defi')
    else localStorage.removeItem(WALLET_MODE_STORAGE_KEY)
  } catch {
    // Storage can be unavailable (a private window, a blocked site). The mode
    // still changes now; it just will not be remembered.
  }
  window.dispatchEvent(new Event(WALLET_MODE_CHANGE_EVENT))
}

/**
 * What follows a change of mode, once it is made. When it moves to another
 * page it returns that page's path, so the splash can stay until it shows.
 */
export type ModeFollowUp = () => string | void

/** Shows the splash for a change of mode and makes the change under it. */
export type ModeSplashHandler = (next: WalletMode, after?: ModeFollowUp) => void

let splash: ModeSplashHandler | null = null

/**
 * The splash (components/ModeSplash.tsx) registers here while it is mounted.
 * Returns the function that unregisters it.
 */
export function registerModeSplash(handler: ModeSplashHandler): () => void {
  splash = handler
  return () => {
    if (splash === handler) splash = null
  }
}

/**
 * Switches to `next` the way a tap on the switch should: through the splash
 * when one is mounted, otherwise at once. `after` runs once the mode has
 * changed, for whatever has to follow it, such as leaving a DeFi screen.
 */
export function requestWalletMode(next: WalletMode, after?: ModeFollowUp): void {
  if (splash) {
    splash(next, after)
    return
  }
  setWalletMode(next)
  after?.()
  modeSettled(next)
}

/** The last mode chosen with the switch since this page was loaded. A stored one, or one from another tab, does not count. */
let switchedTo: WalletMode | null = null

/** Called when a change made with the switch is over: by the splash as it goes, or at once without one. */
export function modeSettled(mode: WalletMode): void {
  switchedTo = mode
  window.dispatchEvent(new Event(WALLET_MODE_SETTLED_EVENT))
}

export const lastSwitchedTo = (): WalletMode | null => switchedTo

/**
 * Calls `onChange` when the mode changes here or in another tab. A change in
 * another tab arrives as a storage event, which is applied to this page's
 * <html> first so both tabs agree.
 */
export function subscribeWalletMode(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== WALLET_MODE_STORAGE_KEY) return
    applyAttribute(e.newValue === 'defi' ? 'defi' : 'basic')
    onChange()
  }
  window.addEventListener(WALLET_MODE_CHANGE_EVENT, onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(WALLET_MODE_CHANGE_EVENT, onChange)
    window.removeEventListener('storage', onStorage)
  }
}
