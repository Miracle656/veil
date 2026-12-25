'use client'

import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronLeft, Fuel, Copy, Check, AlertTriangle } from 'lucide-react'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import {
  ensureFeePayer,
  peekFeePayerKeypair,
  getFeePayerMode,
  getFeePayerDiagnostics,
  hasNoPasskeyHere,
  isFeePayerPrfDowngrade,
  formatFeePayerDiagnostics,
  retryPrfFeePayer,
  spendingKeyOnlyHere,
  type FeePayerMode,
  type FeePayerDiagnostics,
  type PrfRetryResult,
} from '@/lib/feePayer'

const MODE_LABEL: Record<FeePayerMode, string> = {
  'prf-raw': 'PRF (raw)',
  'prf-hkdf': 'PRF (HKDF)',
  legacy: 'Legacy (credential ID)',
  random: 'Random fallback',
  phrase: 'Recovery phrase',
}

const MODE_DESCRIPTION: Record<FeePayerMode, string> = {
  'prf-raw': 'Derived directly from a WebAuthn PRF output on this passkey — the same method the mobile app uses, so this address reproduces on a PRF-capable device.',
  'prf-hkdf': 'Derived by running a WebAuthn PRF output through HKDF — what the web wallet used before it matched mobile. Kept only because this wallet was already pinned this way.',
  legacy: 'Derived from the (non-secret) passkey credential ID. Preserved for wallets created before PRF support with an existing funded account.',
  random: 'Generated at random because your passkey gave no PRF output. Stored only on this device and not derived from public values.',
  phrase: 'Made from your 12-word recovery phrase. Recovering with the phrase on another device gives the same address.',
}

const STATUS_LABEL: Record<string, string> = {
  exists: 'found on-chain — chosen',
  'not-found': 'not found on-chain',
  'network-error': 'probe failed (network error)',
  'not-probed': 'not probed',
}

export default function FeePayerSettingsPage() {
  const router = useRouter()
  useInactivityLock()

  const [address, setAddress] = useState<string | null>(null)
  const [mode, setMode] = useState<FeePayerMode | null>(null)
  const [diagnostics, setDiagnostics] = useState<FeePayerDiagnostics | null>(null)
  const [copied, setCopied] = useState<'address' | 'diagnostics' | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [retry, setRetry] = useState<PrfRetryResult | null>(null)
  const [settled, setSettled] = useState(false)

  const refresh = useCallback(() => {
    const key = peekFeePayerKeypair()?.publicKey() ?? null
    setAddress(key)
    const log = getFeePayerDiagnostics()
    if (!spendingKeyOnlyHere()) {
      setMode(getFeePayerMode())
      setDiagnostics(log)
      return
    }
    // The pinned mode, and the log that repeats it, can be about the other network's wallet. This key is random.
    setMode('random')
    setDiagnostics(log?.chosenPublicKey === key ? { ...log!, chosenMode: 'random', candidates: log!.candidates.map((c) => (c.publicKey === key ? { ...c, mode: 'random' } : c)) } : log)
  }, [])

  useEffect(() => {
    // Idempotent and memoised — if the fee-payer is already established this
    // session (the common case, set up at dashboard mount), this resolves
    // immediately with no prompt and no re-derivation.
    ensureFeePayer(undefined, { passive: true }).finally(() => {
      refresh()
      setSettled(true)
    })
  }, [refresh])

  const downgraded = isFeePayerPrfDowngrade(diagnostics)

  // Only from a tap. Both iOS and Android refuse a WebAuthn ceremony that is
  // not driven by a user gesture, with the same NotAllowedError that produces
  // this state in the first place.
  async function tryAgain() {
    setRetrying(true)
    setRetry(null)
    try {
      const result = await retryPrfFeePayer()
      setRetry(result)
      if (result.ok) refresh()
    } finally {
      setRetrying(false)
    }
  }

  async function copy(text: string, which: 'address' | 'diagnostics') {
    await navigator.clipboard.writeText(text)
    setCopied(which)
    setTimeout(() => setCopied(null), 2000)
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
            Spending account
          </h1>
        </div>

        <p style={{ fontSize: '0.875rem', color: 'var(--muted)', marginBottom: '1.75rem', lineHeight: 1.6 }}>
          Your spending account holds what you send, swap and lend, and it pays the network fees. This page
          shows which one is in use, and how your passkey makes it.
        </p>

        {/* Downgrade warning */}
        {downgraded && (
          <div
            className="card-md"
            style={{ marginBottom: '1.5rem', borderLeft: '3px solid rgba(220,38,38,0.7)', display: 'flex', gap: '0.625rem', alignItems: 'flex-start' }}
          >
            <AlertTriangle size={18} color="rgba(220,38,38,0.9)" strokeWidth={1.75} style={{ flexShrink: 0, marginTop: '0.125rem' }} />
            <div>
              <p style={{ fontWeight: 600, fontSize: '0.875rem', color: 'rgba(220,38,38,0.9)', marginBottom: '0.25rem' }}>
                {mode === 'legacy' ? 'This device uses the legacy gas-account derivation' : 'This device uses a local random gas-account fallback'}
              </p>
              <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                This authenticator produced no WebAuthn PRF result{diagnostics?.prfError ? ` (${diagnostics.prfError})` : ''},
                so {mode === 'legacy' ? 'the legacy credential-id derivation was used to preserve your existing funded account.' : 'a device-local random keypair was generated instead of deriving a key from the public credential ID.'} Your wallet address does not
                depend on this &mdash; it comes from the passkey&apos;s own public key.
                A PRF-capable device probes candidate accounts that exist on-chain,
                so a funded legacy account is preserved across devices. The candidates below show exactly what was tried.
              </p>

            </div>
          </div>
        )}

        {/* Repair.
            Keyed off the pinned mode, NOT off `downgraded`: the downgrade card
            needs `prfAttempted`, which is only true in the session where the
            ceremony ran. Every later visit takes the pinned fast path and
            records `prfAttempted: false`, so a card gated on it is invisible
            exactly when someone comes looking for a way out. Not offered while
            the other network's PRF mode is pinned, as retryPrfFeePayer refuses,
            nor to a wallet recovered from its 12 words, which has no passkey here. */}
        {(mode === 'random' || mode === 'legacy') && !getFeePayerMode()?.startsWith('prf') && !hasNoPasskeyHere() && (
          <div className="card-md" style={{ marginBottom: '1.5rem' }}>
            <p style={{ fontWeight: 600, fontSize: '0.875rem', color: 'var(--fg)', marginBottom: '0.375rem' }}>
              {mode === 'legacy' ? 'Is this the wrong address?' : 'Move this onto your passkey'}
            </p>
            <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.5 }}>
              {mode === 'legacy'
                ? 'If your spending address changed by itself and the new one is empty, your passkey can find the old one. '
                  + 'Tap below and complete the prompt. Nothing is sent, and it only switches while this address is empty.'
                : 'If you dismissed the passkey prompt when this wallet was set up, that is why this account is random. '
                  + 'Try again and complete it. While this account is still empty, the fee payer can move onto a key '
                  + 'your passkey rebuilds on any device.'}
            </p>
            <p style={{ fontSize: '0.8125rem', color: 'var(--fg)', lineHeight: 1.5, marginTop: '0.5rem' }}>
              This changes your spending address. If you have given the one below to anybody, give them the new one: the old
              one must not be used any more.
            </p>
            <button
              type="button"
              onClick={tryAgain}
              disabled={retrying}
              style={{
                marginTop: '0.875rem',
                background: 'var(--gold)',
                border: 'none',
                borderRadius: 999,
                color: '#0F0F0F',
                cursor: retrying ? 'default' : 'pointer',
                fontSize: '0.8125rem',
                fontWeight: 600,
                opacity: retrying ? 0.6 : 1,
                padding: '0.5rem 1rem',
              }}
            >
              {retrying ? 'Asking your passkey…' : 'Try your passkey again and change the address'}
            </button>
          </div>
        )}

        {/* Outside the card above: a successful repair changes the mode, which
            removes that card, and the result must not vanish with it. */}
        {retry && (
          <p
            role="status"
            style={{
              fontSize: '0.8125rem',
              lineHeight: 1.5,
              marginBottom: '1.5rem',
              color: retry.ok ? 'var(--up)' : 'var(--muted)',
            }}
          >
            {retry.ok
              ? retry.foundOnChain
                ? 'Found it. Your spending account is back on the address your passkey makes, shown below.'
                : 'Done. Your fee payer is now derived from your passkey, so any device with it can rebuild this account. '
                  + `Its address is new. Do not give ${retry.previousPublicKey} to anybody any more. Veil keeps its key in this browser, and Home says so if money still arrives there.`
              : retry.message}
          </p>
        )}

        {/* Active fee payer */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', marginBottom: '0.625rem' }}>
          <Fuel size={16} color="var(--accent)" strokeWidth={1.75} />
          <p style={{ fontWeight: 500, fontSize: '0.8125rem', color: 'var(--muted)' }}>
            Active fee payer
          </p>
        </div>

        <div className="card-md" style={{ marginBottom: '1.5rem' }}>
          {address ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem' }}>
                <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.8125rem', wordBreak: 'break-all', color: 'var(--accent)' }}>
                  {address}
                </p>
                <button
                  type="button"
                  onClick={() => copy(address, 'address')}
                  aria-label="Copy fee payer address"
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--fg)', display: 'flex', flexShrink: 0, padding: '0.25rem' }}
                >
                  {copied === 'address' ? <Check size={16} color="var(--up)" /> : <Copy size={16} strokeWidth={1.75} />}
                </button>
              </div>
              <p style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--fg)' }}>
                {mode ? MODE_LABEL[mode] : 'Unknown'}
              </p>
              <p style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '0.25rem', lineHeight: 1.5 }}>
                {mode ? MODE_DESCRIPTION[mode] : 'The derivation mode for this wallet has not been established yet.'}
              </p>
            </>
          ) : (
            <p style={{ fontSize: '0.875rem', color: settled ? 'var(--muted)' : 'var(--faint)' }}>
              {settled
                ? 'This device has no key for your spending account. Home can set it up again.'
                : 'Establishing fee payer…'}
            </p>
          )}
        </div>

        {/* Diagnostics */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.625rem' }}>
          <p style={{ fontWeight: 500, fontSize: '0.8125rem', color: 'var(--muted)' }}>
            Derivation log
          </p>
          {diagnostics && (
            <button
              type="button"
              onClick={() => copy(formatFeePayerDiagnostics(diagnostics), 'diagnostics')}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--up)', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.375rem', padding: 0 }}
            >
              {copied === 'diagnostics' ? <Check size={14} /> : <Copy size={14} strokeWidth={1.75} />}
              {copied === 'diagnostics' ? 'Copied' : 'Copy for bug report'}
            </button>
          )}
        </div>

        <div className="card-md">
          {!diagnostics && (
            <p style={{ fontSize: '0.875rem', color: 'var(--faint)' }}>
              No diagnostic log yet for this session.
            </p>
          )}

          {diagnostics && (
            <>
              <p style={{ fontSize: '0.75rem', color: 'var(--muted)', marginBottom: '0.75rem' }}>
                {diagnostics.probed
                  ? 'Every candidate below was derived and checked against Horizon for an existing account.'
                  : 'This wallet’s mode was already pinned, so no on-chain probe ran this session.'}
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {diagnostics.candidates.map((c) => (
                  <div key={c.mode} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', fontSize: '0.75rem' }}>
                    <div style={{ minWidth: 0 }}>
                      <p style={{ color: c.mode === diagnostics.chosenMode ? 'var(--accent)' : 'var(--fg)', fontWeight: 600 }}>
                        {MODE_LABEL[c.mode]}
                      </p>
                      <p style={{ fontFamily: 'Inconsolata, monospace', color: 'var(--muted)', wordBreak: 'break-all' }}>
                        {c.publicKey}
                      </p>
                    </div>
                    <p style={{ color: 'var(--muted)', flexShrink: 0, textAlign: 'right' }}>
                      {STATUS_LABEL[c.status] ?? c.status}
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
