'use client'

import { Shout } from '@/components/defi/Shout'
import { Front } from '@/components/ui/Front'

export default function OfflinePage() {
  return (
    <Front>
      <div className="veil-open" data-short>
        <Shout lines={['You’re', 'offline']} />
        <p className="veil-lead">Your wallet is safe. Veil needs a connection to read it and to send.</p>
        <button type="button" className="veil-btn" onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    </Front>
  )
}
