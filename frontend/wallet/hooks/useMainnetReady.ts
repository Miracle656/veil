import { useEffect, useState } from 'react'

import { mainnetUsesProxy } from '@/lib/network'

/**
 * Whether this deployment can reach mainnet: only its server knows whether it
 * has a mainnet RPC. False until it has answered. Asked only while `asked`.
 */
export function useMainnetReady(asked = true): boolean {
  const [ready, setReady] = useState(!mainnetUsesProxy())
  useEffect(() => {
    if (!asked || !mainnetUsesProxy()) return
    let cancelled = false
    fetch('/api/rpc/mainnet', { method: 'GET' })
      .then((res) => (res.ok ? res.json() : { configured: false }))
      .then((body: { configured?: boolean }) => {
        if (!cancelled) setReady(Boolean(body?.configured))
      })
      .catch(() => {
        if (!cancelled) setReady(false)
      })
    return () => {
      cancelled = true
    }
  }, [asked])
  return ready
}
