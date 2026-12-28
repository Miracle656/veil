'use client'

/**
 * Brings a user back to Veil Connect after they create or unlock a wallet.
 *
 * Both of those end on the dashboard. When this window was opened by another
 * app and its request is still waiting, the dashboard is the wrong place to
 * leave them, so they are sent back to /connect.
 *
 * Only ever acts on the dashboard, and only when a request is stored in this
 * window. A normal visit is untouched. It acts on Send too when a payment an
 * app asked for was sent and is not confirmed, which /connect says, or when it
 * is no longer in the address (Send was loaded again during the passkey
 * prompt, lib/linkInAddress.ts): /connect fills it in again.
 */

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'

import { readPending } from '@/lib/connectWindow'
import { walletSession } from '@/lib/walletStorage'

export function ConnectResume() {
  const pathname = usePathname()
  const router = useRouter()

  useEffect(() => {
    if (pathname !== '/dashboard' && pathname !== '/send') return
    const pending = readPending()
    if (!pending) return
    if (pathname === '/send' && !pending.sent && (pending.request.type !== 'pay' || window.location.search)) return
    if (!walletSession.getItem('invisible_wallet_address')) return
    router.replace(`/connect?app=${encodeURIComponent(pending.appId)}`)
  }, [pathname, router])

  return null
}
