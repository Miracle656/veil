'use client'

/**
 * The splash between Basic and DeFi. It fades in over the page, the mode
 * changes underneath it, it says what the new mode holds, and it fades away.
 * A tap or any key ends it early. With reduced motion there is no splash: the
 * mode changes at once, and a screen reader hears the same news either way.
 *
 * Mounted once, in the root layout. Every route's layout mounts its own
 * AppShell, so a splash in AppShell went with it when a change moved to
 * another page: Basic from a DeFi screen goes home. Here it stays, and it
 * waits for that page to show before it fades, up to SPLASH_LANDING_LIMIT.
 *
 * ModeSwitch asks for a change through requestWalletMode (lib/walletMode.ts),
 * which hands it here.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePathname } from 'next/navigation'

import { NAV_DEFI, NAV_MAIN, type NavItem } from '@/components/navItems'
import { VeilMark } from '@/components/ui/VeilMark'
import { DEFI_FEATURES, type DefiStatus } from '@/lib/defiFeatures'
import { registerModeSplash, setWalletMode, type ModeFollowUp, type WalletMode } from '@/lib/walletMode'

/** How long each part lasts, in milliseconds. The mode changes when the fade in ends. */
export const SPLASH_TIMING = { fadeIn: 280, hold: 1400, fadeOut: 420 } as const

/**
 * The longest the splash waits, after its hold, for the page a change moves to.
 * Long, because fading early shows the screen that was just left. A tap still
 * ends it at once.
 */
export const SPLASH_LANDING_LIMIT = 20_000

const STATUS_WORD: Record<DefiStatus, string> = { building: 'Being built', testnet: 'Testnet', live: 'Live' }

/** The everyday screens Basic is for, as the menu names them. */
const BASIC_SCREENS = ['/send', '/receive', '/swap', '/earn', '/buy-ngn', '/bills']

export const SPLASH_COPY: Record<WalletMode, { title: string; lede: string; foot: string }> = {
  defi: {
    title: 'DeFi',
    lede: 'Perps, stocks, yield and cross-chain USDC join your menu and home screen.',
    foot: 'Nothing moves and nothing is locked. Switch back any time.',
  },
  basic: {
    title: 'Basic',
    lede: 'The everyday wallet: send, receive, swap and save. The DeFi tools leave the menu.',
    foot: 'Your money and any open positions stay as they are.',
  },
}

/** What the splash lists for a mode: menu entries, with a DeFi screen's status beside it. */
export function splashItems(mode: WalletMode): { item: NavItem; status: string | null }[] {
  if (mode === 'basic') {
    return NAV_MAIN.filter((i) => BASIC_SCREENS.includes(i.href)).map((item) => ({ item, status: null }))
  }
  return NAV_DEFI.filter((i) => i.href !== '/defi').map((item) => {
    const slug = item.href.startsWith('/defi/') ? item.href.slice('/defi/'.length) : null
    const feature = slug ? DEFI_FEATURES.find((f) => f.slug === slug) : undefined
    return { item, status: feature ? STATUS_WORD[feature.status] : null }
  })
}

type Phase = 'in' | 'shown' | 'out'

export function ModeSplash() {
  const [shown, setShown] = useState<{ mode: WalletMode; phase: Phase } | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const pending = useRef<{ next: WalletMode; after?: ModeFollowUp } | null>(null)
  // Emptied in place, never replaced, so a cleanup's copy of it stays current.
  const timers = useRef<number[]>([])
  // The handlers below read each other through this, so the registered one never goes stale.
  const steps = useRef<{ apply: () => void; finish: (now?: boolean) => void }>({ apply: () => {}, finish: () => {} })
  const clearTimers = (list: number[]) => list.splice(0).forEach((t) => window.clearTimeout(t))

  const pathname = usePathname()
  const path = useRef(pathname)
  // The page a change moved to, until it shows; and whether the hold is over
  // and only that is left to wait for.
  const landing = useRef<string | null>(null)
  const waiting = useRef(false)

  steps.current.apply = () => {
    const change = pending.current
    if (!change) return
    pending.current = null
    setWalletMode(change.next)
    const target = change.after?.()
    landing.current = typeof target === 'string' && target !== path.current ? target : null
  }
  // Fades away: at once, or when the hold ends, once the page it moved to shows.
  steps.current.finish = (now = false) => {
    clearTimers(timers.current)
    steps.current.apply()
    if (!now && landing.current !== null) {
      waiting.current = true
      timers.current.push(window.setTimeout(() => steps.current.finish(true), SPLASH_LANDING_LIMIT))
      return
    }
    waiting.current = false
    landing.current = null
    setShown((s) => (s ? { ...s, phase: 'out' } : s))
    timers.current.push(window.setTimeout(() => setShown(null), SPLASH_TIMING.fadeOut))
  }

  useEffect(() => {
    path.current = pathname
    if (landing.current === null || pathname !== landing.current) return
    landing.current = null
    if (waiting.current) steps.current.finish(true)
  }, [pathname])

  useEffect(() => {
    const list = timers.current
    const step = steps.current
    const unregister = registerModeSplash((next, after) => {
      const copy = SPLASH_COPY[next]
      setAnnouncement(`${copy.title} mode. ${copy.lede}`)
      // A change still waiting under an earlier splash is made first.
      clearTimers(list)
      step.apply()
      landing.current = null
      waiting.current = false
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        setShown(null)
        setWalletMode(next)
        after?.()
        return
      }
      pending.current = { next, after }
      setShown({ mode: next, phase: 'in' })
      list.push(window.setTimeout(() => step.apply(), SPLASH_TIMING.fadeIn))
      list.push(window.setTimeout(() => step.finish(), SPLASH_TIMING.fadeIn + SPLASH_TIMING.hold))
    })
    return () => {
      unregister()
      clearTimers(list)
      // Leaving mid-splash still makes the change that was asked for.
      step.apply()
    }
  }, [])

  // Drawn first at opacity 0, then shown on the next frame, so it fades in.
  const phase = shown?.phase
  useEffect(() => {
    if (phase !== 'in') return
    const frame = window.requestAnimationFrame(() => setShown((s) => (s && s.phase === 'in' ? { ...s, phase: 'shown' } : s)))
    return () => window.cancelAnimationFrame(frame)
  }, [phase])

  // Any key ends it early, as a tap does.
  const active = shown !== null && shown.phase !== 'out'
  useEffect(() => {
    if (!active) return
    const onKey = () => steps.current.finish(true)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const copy = shown ? SPLASH_COPY[shown.mode] : null
  return (
    <>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
      {shown &&
        copy &&
        createPortal(
          <div
            className="veil-mode-splash"
            data-mode={shown.mode}
            data-phase={shown.phase}
            data-testid="mode-splash"
            aria-hidden="true"
            onClick={() => steps.current.finish(true)}
          >
            <div className="veil-mode-splash__glow" />
            <div className="veil-mode-splash__card">
              <VeilMark size={44} color="var(--splash-accent)" className="mx-auto" />
              <p className="veil-mode-splash__eyebrow">Switching to</p>
              <p className="veil-mode-splash__title">{copy.title}</p>
              <p className="veil-mode-splash__lede">{copy.lede}</p>
              <ul className="veil-mode-splash__items">
                {splashItems(shown.mode).map(({ item, status }, i) => (
                  <li key={item.href} className="veil-mode-splash__item" style={{ ['--i' as string]: i }}>
                    <item.Icon size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>{item.label}</span>
                    {status && <span className="veil-mode-splash__status">{status}</span>}
                  </li>
                ))}
              </ul>
              <p className="veil-mode-splash__foot">{copy.foot}</p>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
