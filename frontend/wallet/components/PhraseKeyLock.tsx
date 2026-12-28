'use client'

/**
 * The lock of a wallet that came back with its 12 words. Their key signs for
 * the wallet with no prompt (lib/phraseSigner.ts), and not every page has the
 * idle lock, so this one is in the layout: while the key is in the tab, every
 * page locks after the time set in Settings, and one tab's lock is every tab's.
 * It does nothing for a wallet with a passkey.
 */

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'

import { lockThisTab } from '@/hooks/useInactivityLock'
import { LAST_LOCKED, dropPhraseKey, holdsPhraseKey, notePhraseKeyUsed, phraseKeyIsOver } from '@/lib/phraseSigner'
import { txActive } from '@/lib/txState'

const USE = ['mousemove', 'keydown', 'touchstart', 'click', 'scroll'] as const
/** How often it looks, and how often it notes that the wallet is in use. */
const EVERY_MS = 5_000

export function PhraseKeyLock() {
  const router = useRouter()
  const pathname = usePathname()

  useEffect(() => {
    let noted = 0

    /** Locks this tab if its key is over. The key goes first, so that nothing signs on the way to /lock. */
    const lockIfOver = (): boolean => {
      if (!holdsPhraseKey() || txActive() || !phraseKeyIsOver()) return false
      dropPhraseKey({ everywhere: true })
      lockThisTab(router)
      return true
    }
    // Looked at before it counts as use: the first touch after the computer slept finds it locked.
    const used = () => {
      if (!holdsPhraseKey() || Date.now() - noted < EVERY_MS || lockIfOver()) return
      noted = Date.now()
      notePhraseKeyUsed()
    }
    const inAnotherTab = (event: StorageEvent) => { if (event.key === LAST_LOCKED()) lockIfOver() }

    lockIfOver()
    const timer = setInterval(lockIfOver, EVERY_MS)
    for (const event of USE) window.addEventListener(event, used, { passive: true })
    document.addEventListener('visibilitychange', lockIfOver)
    window.addEventListener('storage', inAnotherTab)
    return () => {
      clearInterval(timer)
      for (const event of USE) window.removeEventListener(event, used)
      document.removeEventListener('visibilitychange', lockIfOver)
      window.removeEventListener('storage', inAnotherTab)
    }
  }, [router, pathname])

  return null
}
