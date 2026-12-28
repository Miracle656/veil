'use client'

/**
 * On mainnet, where a page works only on testnet: one press to try it there.
 *
 * The press switches this browser to testnet and loads the page again. That
 * leads through whatever stands between, a passkey to unlock a testnet wallet
 * or to make one, and back to this page (lib/unlockReturn.ts). Each network's
 * wallet has its own place in storage, so the mainnet one is not touched.
 */
import { useState } from 'react'

import { NETWORK_NOT_KEPT_MESSAGE, setActiveNetwork } from '@/lib/network'

export function TryTestnet({ beside = false, page }: {
  /** Beside a button that does the page's own work, which stays the solid one. */
  beside?: boolean
  /** The page to load in place of this one, a path of this app: a payment that is to be made there. */
  page?: string
}) {
  const [state, setState] = useState<'ready' | 'switching' | 'failed'>('ready')
  return (
    <div className="veil-to-testnet" data-tour="try-testnet">
      <button
        type="button"
        className={beside ? 'veil-btn veil-btn--line' : 'veil-btn'}
        disabled={state === 'switching'}
        onClick={() => {
          setState('switching')
          // Loads the page again when it worked; nothing after this runs then.
          if (!setActiveNetwork('testnet', page)) setState('failed')
        }}
      >
        {state === 'switching' ? 'Switching…' : 'Try it with test money'}
      </button>
      {state === 'failed' ? (
        <p role="alert" className="veil-error">
          {NETWORK_NOT_KEPT_MESSAGE}
        </p>
      ) : (
        <p className="veil-hint">
          Test money has no value. Your mainnet wallet stays as it is, and “Testnet” at the top of the page brings you back to it.
        </p>
      )}
    </div>
  )
}
