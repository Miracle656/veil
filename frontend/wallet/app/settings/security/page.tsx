'use client'

import { useEffect, useState } from 'react'

import { PageHeader, Part } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import {
  type IdleTimeout,
  IDLE_TIMEOUT_OPTIONS,
  DEFAULT_IDLE_TIMEOUT,
  getIdleTimeout,
  setIdleTimeout,
} from '@/lib/idle-lock'

function optionLabel(option: IdleTimeout): string {
  return option === 'never' ? 'Never' : `${option} minutes`
}

const OPTION_DESC: Record<string, string> = {
  '5': 'The safest',
  '15': 'Right for most people',
  '30': 'Asks less often',
  never: 'Not recommended',
}

export default function SecuritySettingsPage() {
  useInactivityLock()

  // Read the persisted value after mount to avoid a hydration mismatch.
  const [selected, setSelected] = useState<IdleTimeout>(DEFAULT_IDLE_TIMEOUT)
  useEffect(() => {
    setSelected(getIdleTimeout())
  }, [])

  function choose(option: IdleTimeout) {
    setIdleTimeout(option)
    setSelected(option)
  }

  return (
    <div className="veil-page">
      <PageHeader title="Security" back={{ href: '/settings', name: 'Settings' }} />

      <Part
        title="Lock by itself"
        lead="Veil asks for your passkey again after this long with nothing happening. Switching tabs or apps starts the time again."
      >
        <fieldset className="veil-options">
          <legend className="sr-only">Lock after</legend>
          {IDLE_TIMEOUT_OPTIONS.map((option) => (
            <label key={String(option)} className="veil-option">
              <input type="radio" name="idle-lock" className="sr-only" checked={option === selected} onChange={() => choose(option)} />
              <strong>{optionLabel(option)}</strong>
              <span>{OPTION_DESC[String(option)]}</span>
            </label>
          ))}
        </fieldset>

        {selected === 'never' && (
          <p role="status" className="vw-notice vw-notice--warn mt-5">
            Anyone who can use this device can now use your wallet without your passkey. Choose this only on a device
            nobody else touches.
          </p>
        )}
      </Part>
    </div>
  )
}
