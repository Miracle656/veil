'use client'

import { useEffect, useState } from 'react'

import { storageIsDear } from '@/lib/testnetStorage'

/** Why testnet's fees look high, beside the first of them, and only while storage there is dear. */
export function TestFeesNote({ className = 'veil-small' }: { className?: string }) {
  const [dear, setDear] = useState(false)
  useEffect(() => {
    let here = true
    void storageIsDear().then((is) => here && setDear(is))
    return () => {
      here = false
    }
  }, [])
  if (!dear) return null
  return (
    <p className={className} data-testid="test-fees-note">
      These fees are test money. Storing data on the test network costs far more than usual at the moment.
    </p>
  )
}
