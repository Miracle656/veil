import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { txActive } from '@/lib/txState'
import { createIdleWatcher } from '@/lib/idle-lock'
import { readPending, writePending } from '@/lib/connectWindow'
import { keepForUnlock } from '@/lib/unlockReturn'

/** What a lock does: empty this tab's session, all but the page to come back to and what was sent for another app, and show /lock. */
export function lockThisTab(router: { replace: (path: string) => void }): void {
  const asked = readPending()
  sessionStorage.clear()
  // What another app asked for and was sent stays known as sent (lib/connect.ts).
  if (asked?.sent) writePending(asked)
  keepForUnlock()
  router.replace('/lock')
}

/**
 * Locks the wallet after a configurable period of inactivity.
 *
 * Behaviour and the timeout itself live in `lib/idle-lock.ts`; this hook just
 * wires the watcher to Next's router and the session store. On lock it calls
 * {@link lockThisTab}, and `/lock` re-prompts the passkey. A page without this
 * hook does not lock, except while the key of a wallet's 12 words is in the tab
 * (components/PhraseKeyLock.tsx).
 * The timeout (5 / 15 / 30 minutes, or never) is configured in
 * Settings → Security and applied immediately.
 */
export function useInactivityLock() {
  const router = useRouter()

  useEffect(() => {
    const watcher = createIdleWatcher({
      onLock: () => lockThisTab(router),
      // Never lock mid-transaction.
      shouldDefer: txActive,
    })
    watcher.start()
    return () => watcher.stop()
  }, [router])
}
