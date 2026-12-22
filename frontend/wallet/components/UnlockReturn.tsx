'use client'

/**
 * Notes the page on screen, so that unlocking goes back to it
 * (lib/unlockReturn.ts). It is in the layout because that stays while pages
 * change, so it knows which one led to /lock.
 */

import { useEffect } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

import { visitPage } from '@/lib/unlockReturn'

export function UnlockReturn() {
  const pathname = usePathname() ?? ''
  const query = useSearchParams()?.toString() ?? ''

  useEffect(() => visitPage(pathname, query), [pathname, query])

  return null
}
