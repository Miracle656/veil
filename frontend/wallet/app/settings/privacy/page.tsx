'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronLeft, ShieldCheck, Shield, ArrowRight } from 'lucide-react'
import { getSentryOptIn, setSentryOptIn, initSentry } from '@/lib/sentry'
import { isPrivacyEnabled } from '@/lib/privacy/config'
import { StealthSweepCard } from '@/components/StealthSweepCard'

export default function PrivacySettingsPage() {
  const router = useRouter()
  const [optIn, setOptIn] = useState(false)

  useEffect(() => {
    setOptIn(getSentryOptIn())
  }, [])

  function toggle() {
    const next = !optIn
    setSentryOptIn(next)
    setOptIn(next)
    if (next) initSentry()
  }

  return (
    <div className="wallet-shell" style={{ padding: '1.5rem 1.25rem 4rem' }}>
      <div style={{ maxWidth: 480, width: '100%', margin: '0 auto' }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.75rem' }}>
          <button
            type="button"
            onClick={() => router.push('/settings')}
            aria-label="Back to settings"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--fg)', display: 'flex', padding: 0 }}
          >
            <ChevronLeft size={22} strokeWidth={1.75} />
          </button>
          <h1 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.375rem', color: 'var(--fg)' }}>
            Privacy
          </h1>
        </div>

        {/* Error reporting section */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', marginBottom: '0.5rem' }}>
          <ShieldCheck size={16} color="var(--accent)" strokeWidth={1.75} />
          <p style={{ fontWeight: 500, fontSize: '0.8125rem', color: 'var(--muted)' }}>
            Error reporting
          </p>
        </div>
        <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.6, marginBottom: '1rem' }}>
          Help improve Veil by sending anonymous crash reports. No addresses, amounts, or
          personal data are ever included. Disabled by default.
        </p>

        <button
          type="button"
          onClick={toggle}
          className="card"
          aria-pressed={optIn}
          style={{
            textAlign: 'left',
            cursor: 'pointer',
            width: '100%',
            border: `1px solid ${optIn ? 'var(--accent)' : 'var(--line)'}`,
            background: 'var(--card)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Send crash reports</p>
              <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', marginTop: '0.25rem' }}>
                {optIn ? 'Enabled — thank you for helping improve Veil' : 'Disabled'}
              </p>
            </div>
            {/* Toggle pill */}
            <div
              aria-hidden="true"
              style={{
                width: 44,
                height: 24,
                borderRadius: 12,
                background: optIn ? 'var(--gold)' : 'var(--line)',
                position: 'relative',
                flexShrink: 0,
                transition: 'background 0.2s',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: 3,
                  left: optIn ? 23 : 3,
                  width: 18,
                  height: 18,
                  borderRadius: '50%',
                  background: 'var(--off-white)',
                  transition: 'left 0.2s',
                }}
              />
            </div>
          </div>
        </button>

        <p style={{ fontSize: '0.75rem', color: 'var(--faint)', marginTop: '0.75rem', lineHeight: 1.6, marginBottom: '2rem' }}>
          Reports are sent to Sentry and contain only stack traces with wallet addresses and
          amounts stripped out. You can opt out at any time.
        </p>

        {isPrivacyEnabled() && (
          <>
            {/* Private Payments (SPP) section. Flag-gated and testnet-only like
                every privacy surface; the screen it links to states plainly
                what a private send does and does not promise. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', marginBottom: '0.5rem' }}>
              <Shield size={16} color="var(--up)" strokeWidth={1.75} />
              <p style={{ fontWeight: 500, fontSize: '0.8125rem', color: 'var(--muted)' }}>
                Private payments (SPP)
              </p>
            </div>
            <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.6, marginBottom: '1rem' }}>
              An experimental, unaudited testnet preview. Stellar Private Payments moves value
              inside shielded pools; the recipient must have registered their privacy keys first.
            </p>

            <button
              type="button"
              onClick={() => router.push('/privacy/send')}
              className="card"
              style={{
                textAlign: 'left',
                cursor: 'pointer',
                width: '100%',
                border: '1px solid var(--line)',
                background: 'var(--card)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '1rem 1.25rem',
              }}
            >
              <div>
                <p style={{ fontWeight: 500, fontSize: '0.9375rem', color: 'var(--fg)' }}>
                  Open Private Send
                </p>
                <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', marginTop: '0.25rem' }}>
                  Send shielded XLM between registered testnet wallets
                </p>
              </div>
              <ArrowRight size={18} color="var(--up)" />
            </button>

            <button
              type="button"
              onClick={() => router.push('/privacy/unshield')}
              className="card"
              style={{
                textAlign: 'left',
                cursor: 'pointer',
                width: '100%',
                marginTop: '0.75rem',
                border: '1px solid var(--line)',
                background: 'var(--card)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '1rem 1.25rem',
              }}
            >
              <div>
                <p style={{ fontWeight: 500, fontSize: '0.9375rem', color: 'var(--fg)' }}>
                  Unshield Funds
                </p>
                <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', marginTop: '0.25rem' }}>
                  Move shielded XLM back out to a public address — visible on-chain
                </p>
              </div>
              <ArrowRight size={18} color="var(--up)" />
            </button>

            {/* Stealth receipts: delayed sweeps into this wallet. The card also needs
                the stealth flag (isStealthSweepEnabled) and renders nothing without it. */}
            <StealthSweepCard />
          </>
        )}
      </div>
    </div>
  )
}
