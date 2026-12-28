'use client'

/** What stands at an address with no page: that there is none, and the way Home. */
import { useEffect, useState } from 'react'
import Link from 'next/link'

import { Shout } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'
import { walletSession } from '@/lib/walletStorage'

/** The address of a money link whose # was written as %23 on the way, as it was sent. Null for any other. */
export function linkAt(path: string): string | null {
  const [, page, after] = /^(\/mt?)%23(.+)$/.exec(path) ?? []
  return page && after ? `${page}#${after}` : null
}

export function NotFoundScreen() {
  // Home of a wallet that is open. Anybody else starts at the first page, which leads to the lock where there is a wallet.
  const [home, setHome] = useState('/')
  useEffect(() => {
    const link = linkAt(window.location.pathname)
    if (link) window.location.replace(link)
  }, [])
  useEffect(() => { if (walletSession.getItem('invisible_wallet_address')) setHome('/dashboard') }, [])
  return (
    <Front>
      <div className="veil-open" data-short>
        <Shout lines={['Nothing', 'here *']} thing="card" />
        <p className="veil-lead">Veil has no page at this address.</p>
        <Link href={home} className="veil-btn">Go to Home</Link>
      </div>
    </Front>
  )
}
