'use client'

import { useState, useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { X, Share, SquarePlus } from 'lucide-react'

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[]
  readonly userChoice: Promise<{
    outcome: 'accepted' | 'dismissed'
    platform: string
  }>
  prompt(): Promise<void>
}

const CLOSED_AT = 'veil_install_dismissed'
/** Once closed, it stays closed in this browser for 90 days. */
const STAYS_CLOSED_MS = 90 * 24 * 60 * 60 * 1000

function closedLately(): boolean {
  try {
    const at = Number(localStorage.getItem(CLOSED_AT))
    return at > 0 && Date.now() - at < STAYS_CLOSED_MS
  } catch {
    return false
  }
}

/**
 * Offers to install Veil as an app. A small card on Home only: every other
 * screen has something to do on it, and this must not lie on top of that.
 */
export function InstallBanner() {
  const home = usePathname() === '/dashboard'
  const [closed, setClosed] = useState(true)
  const [ios, setIos] = useState(false)
  /** Chrome's own prompt, kept until it is asked for. */
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null)

  useEffect(() => {
    const installed =
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    if (installed) return

    setClosed(closedLately())
    setIos(/iphone|ipad|ipod/i.test(navigator.userAgent))

    // Chrome may offer this again at any time, also after it was closed here.
    const offered = (event: Event) => {
      event.preventDefault()
      setPrompt(event as BeforeInstallPromptEvent)
    }
    window.addEventListener('beforeinstallprompt', offered)
    return () => window.removeEventListener('beforeinstallprompt', offered)
  }, [])

  const close = () => {
    try {
      localStorage.setItem(CLOSED_AT, String(Date.now()))
    } catch {
      // Storage is off: it stays closed until the page is loaded again.
    }
    setClosed(true)
  }

  const install = async () => {
    if (!prompt) return
    // Chrome lets each prompt be used once.
    setPrompt(null)
    await prompt.prompt()
    const { outcome } = await prompt.userChoice
    if (outcome === 'dismissed') close()
  }

  if (!home || closed || !(ios || prompt)) return null

  return (
    <aside className="veil-install on-sand" aria-labelledby="veil-install-title">
      <div className="veil-install__head">
        <h2 id="veil-install-title">Install Veil</h2>
        <button type="button" className="veil-iconbtn" aria-label="Close" onClick={close}>
          <X size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {prompt ? (
        <>
          <p>It opens like any other app, with its own icon.</p>
          <button type="button" className="btn-gold" onClick={() => void install()}>
            Install
          </button>
        </>
      ) : (
        <p>
          In Safari, tap <Share size={16} strokeWidth={1.75} aria-hidden /> <strong>Share</strong>, then{' '}
          <SquarePlus size={16} strokeWidth={1.75} aria-hidden /> <strong>Add to Home Screen</strong>.
        </p>
      )}
    </aside>
  )
}
