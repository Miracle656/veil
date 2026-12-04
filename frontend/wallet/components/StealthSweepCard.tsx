'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Shield, Clock, ChevronDown, ChevronUp, Copy, RotateCcw, Check, X } from 'lucide-react'

import {
  type PendingStealthSweep,
  executeStealthSweep,
  getMyStealthMetaAddress,
  getPendingStealthSweeps,
  getStealthLinkageDisclosure,
  ingestStealthPayment,
  isStealthSweepEnabled,
  removePendingStealthSweep,
  runDueStealthSweeps,
} from '@/lib/privacy/stealthSweep'

export interface StealthSweepCardProps {
  onSweepComplete?: (sweepId: string, txHash: string) => void
}

const TICK_MS = 15_000

const muted = 'rgba(246,247,248,0.5)'
const dim = 'rgba(246,247,248,0.4)'
const inputStyle: React.CSSProperties = {
  width: '100%',
  background: 'rgba(0,0,0,0.25)',
  border: '1px solid rgba(246,247,248,0.12)',
  borderRadius: 8,
  padding: '0.5rem 0.625rem',
  color: 'var(--off-white, #f6f7f8)',
  fontSize: '0.75rem',
  fontFamily: 'monospace',
  boxSizing: 'border-box',
}

/**
 * Stealth receipts (receive only): the meta-address to share, an import for a
 * received XLM payment, and the queue of delayed sweeps into this wallet.
 * Renders nothing unless both the privacy preview and the stealth scheme flag
 * are enabled (`isStealthSweepEnabled`, never on mainnet).
 */
export function StealthSweepCard(props: StealthSweepCardProps) {
  if (!isStealthSweepEnabled()) return null
  return <StealthSweepCardInner {...props} />
}

function StealthSweepCardInner({ onSweepComplete }: StealthSweepCardProps) {
  const [sweeps, setSweeps] = useState<PendingStealthSweep[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [disclosureOpen, setDisclosureOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [metaAddress, setMetaAddress] = useState<string | null>(null)
  const [ephemeralKey, setEphemeralKey] = useState('')
  const [now, setNow] = useState(Date.now())
  const onCompleteRef = useRef(onSweepComplete)
  onCompleteRef.current = onSweepComplete

  const refresh = useCallback(() => {
    setNow(Date.now())
    setSweeps(getPendingStealthSweeps())
  }, [])

  // Executor: runs every sweep whose delay has elapsed, and resolves any
  // submitted sweep still awaiting confirmation, while the wallet is unlocked.
  useEffect(() => {
    let cancelled = false
    let running = false
    const tick = async () => {
      refresh()
      if (running) return
      running = true
      try {
        setMetaAddress(getMyStealthMetaAddress())
        const results = await runDueStealthSweeps()
        for (const r of results) if (r.txHash) onCompleteRef.current?.(r.id, r.txHash)
      } finally {
        running = false
        if (!cancelled) refresh()
      }
    }
    void tick()
    const interval = setInterval(() => void tick(), TICK_MS)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [refresh])

  async function handleSweep(sweepId: string, force: boolean) {
    setBusy(sweepId)
    setErrorMessage(null)
    try {
      const result = await executeStealthSweep(sweepId, { force })
      onSweepComplete?.(sweepId, result.txHash)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
      refresh()
    }
  }

  function handleDismiss(sweepId: string) {
    try {
      removePendingStealthSweep(sweepId)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    }
    refresh()
  }

  async function handleImport(e: React.FormEvent) {
    e.preventDefault()
    setBusy('import')
    setErrorMessage(null)
    try {
      await ingestStealthPayment({ ephemeralPublicKey: ephemeralKey.trim() })
      setEphemeralKey('')
      setImportOpen(false)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
      refresh()
    }
  }

  const disclosure = getStealthLinkageDisclosure()
  // Completed rows stay (with their hash) until dismissed.
  const visible = sweeps
  const open = sweeps.filter((s) => s.status !== 'completed')

  return (
    <div
      className="card"
      style={{
        background: 'var(--surface, #16181b)',
        border: '1px solid var(--border-dim, rgba(246, 247, 248, 0.12))',
        borderRadius: 14,
        padding: '1.25rem',
        marginTop: '1.25rem',
        marginBottom: '1.25rem',
        color: 'var(--off-white, #f6f7f8)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.875rem', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}>
          <Shield size={18} color="var(--gold, #c5a059)" />
          <h3 style={{ margin: 0, fontSize: '0.9375rem', fontWeight: 600, letterSpacing: '0.02em' }}>
            Stealth receipts{open.length > 0 ? ` (${open.length})` : ''}
          </h3>
        </div>
        <button
          type="button"
          onClick={() => setDisclosureOpen(!disclosureOpen)}
          aria-expanded={disclosureOpen}
          style={{
            background: 'none',
            border: 'none',
            color: muted,
            cursor: 'pointer',
            fontSize: '0.75rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.25rem',
            padding: '0.25rem 0.5rem',
          }}
        >
          <span>What observers see</span>
          {disclosureOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {disclosureOpen && (
        <div
          style={{
            background: 'rgba(0, 0, 0, 0.25)',
            border: '1px solid rgba(246, 247, 248, 0.08)',
            borderRadius: 10,
            padding: '1rem',
            marginBottom: '1rem',
            fontSize: '0.8125rem',
            lineHeight: 1.5,
          }}
        >
          <p style={{ margin: '0 0 0.5rem', color: 'rgba(246, 247, 248, 0.85)' }}>{disclosure.summary}</p>
          <div style={{ marginBottom: '0.625rem' }}>
            <strong style={{ color: '#34d399', display: 'block', marginBottom: '0.25rem' }}>What is hidden:</strong>
            <ul style={{ margin: 0, paddingLeft: '1.25rem', color: 'rgba(246, 247, 248, 0.75)' }}>
              {disclosure.hiddenGuarantees.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <div style={{ marginBottom: '0.625rem' }}>
            <strong style={{ color: '#f87171', display: 'block', marginBottom: '0.25rem' }}>
              What an observer can still correlate:
            </strong>
            <ul style={{ margin: 0, paddingLeft: '1.25rem', color: 'rgba(246, 247, 248, 0.75)' }}>
              {disclosure.observableLinkage.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <p style={{ margin: 0, fontStyle: 'italic', color: 'var(--gold, #c5a059)', fontSize: '0.75rem' }}>
            {disclosure.recommendation}
          </p>
        </div>
      )}

      <p style={{ margin: '0 0 0.875rem', fontSize: '0.75rem', color: muted, lineHeight: 1.5 }}>
        Receive only, XLM only. Veil cannot pay a stealth meta-address yet, so the sender needs their own tool to
        derive the one-time address and give you its key.
      </p>

      {/* Meta-address to share with senders */}
      <div style={{ fontSize: '0.75rem', marginBottom: '0.875rem' }}>
        <div style={{ color: dim, marginBottom: '0.25rem' }}>Your stealth meta-address</div>
        {metaAddress ? (
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
            <code style={{ wordBreak: 'break-all', fontSize: '0.6875rem', flex: 1 }}>{metaAddress}</code>
            <button
              type="button"
              aria-label="Copy stealth meta-address"
              onClick={() => void navigator.clipboard?.writeText(metaAddress)}
              style={{ background: 'none', border: 'none', color: muted, cursor: 'pointer', padding: 0 }}
            >
              <Copy size={14} />
            </button>
          </div>
        ) : (
          <div style={{ color: muted }}>
            Unlock your wallet with a passkey that supports PRF to receive stealth payments.
          </div>
        )}
      </div>

      {errorMessage && (
        <div
          role="alert"
          style={{
            background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            borderRadius: 8,
            padding: '0.625rem 0.75rem',
            marginBottom: '0.875rem',
            fontSize: '0.8125rem',
            color: '#f87171',
            wordBreak: 'break-word',
          }}
        >
          {errorMessage}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        {visible.map((sweep) => (
          <SweepRow
            key={sweep.id}
            sweep={sweep}
            now={now}
            busy={busy === sweep.id}
            onSweep={(force) => void handleSweep(sweep.id, force)}
            onDismiss={() => handleDismiss(sweep.id)}
          />
        ))}
      </div>

      {/* Import a received payment */}
      <div style={{ marginTop: visible.length > 0 ? '0.875rem' : 0 }}>
        {importOpen ? (
          <form onSubmit={handleImport} style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <label style={{ fontSize: '0.75rem', color: dim }}>
              Ephemeral key from the sender (64 hex characters)
              <input
                value={ephemeralKey}
                onChange={(e) => setEphemeralKey(e.target.value)}
                required
                spellCheck={false}
                autoComplete="off"
                style={{ ...inputStyle, marginTop: '0.25rem' }}
              />
            </label>
            <p style={{ margin: 0, fontSize: '0.75rem', color: dim, lineHeight: 1.4 }}>
              Keep this key until the payment is swept. It is stored only in this browser, not on chain and not in
              your backup: if site data is cleared first, you will need it from the sender again.
            </p>
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
              <button type="button" className="btn-secondary" style={{ width: 'auto', fontSize: '0.75rem' }} onClick={() => setImportOpen(false)}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn-secondary"
                disabled={busy === 'import' || !metaAddress}
                style={{ width: 'auto', fontSize: '0.75rem' }}
              >
                {busy === 'import' ? 'Checking' : 'Add payment'}
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setImportOpen(true)}
            disabled={!metaAddress}
            style={{ width: 'auto', fontSize: '0.75rem', padding: '0.375rem 0.75rem' }}
          >
            Add a received stealth payment
          </button>
        )}
      </div>
    </div>
  )
}

function SweepRow({
  sweep,
  now,
  busy,
  onSweep,
  onDismiss,
}: {
  sweep: PendingStealthSweep
  now: number
  busy: boolean
  onSweep: (force: boolean) => void
  onDismiss: () => void
}) {
  const done = sweep.status === 'completed'
  const remainingSeconds = Math.max(0, Math.ceil((sweep.scheduledExecutionTime - now) / 1000))
  const waiting = sweep.status === 'pending' && remainingSeconds > 0
  const label = done
    ? 'Swept'
    : sweep.status === 'failed'
      ? 'Sweep failed'
      : sweep.status === 'submitted'
        ? 'Waiting for confirmation'
        : waiting
          ? `Sweeps in ~${Math.ceil(remainingSeconds / 60)} min`
          : 'Sweeping when unlocked'
  const tone = done ? '#34d399' : sweep.status === 'failed' ? '#f87171' : waiting ? 'var(--gold, #c5a059)' : 'var(--teal, #2dd4bf)'

  return (
    <div
      style={{
        background: 'rgba(246, 247, 248, 0.03)',
        border: '1px solid rgba(246, 247, 248, 0.08)',
        borderRadius: 10,
        padding: '0.875rem',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.5rem', gap: '0.5rem' }}>
        <div>
          <span style={{ fontSize: '1rem', fontWeight: 600 }}>
            +{done && sweep.sweptAmount ? sweep.sweptAmount : sweep.amount} {sweep.asset.code}
          </span>
          <div style={{ fontSize: '0.75rem', color: muted, marginTop: '0.125rem' }}>
            {done
              ? 'Moved into your wallet (after the reserve and fee)'
              : 'At a one-time stealth address, above its 1 XLM reserve'}
          </div>
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.375rem',
            fontSize: '0.75rem',
            color: tone,
            padding: '0.25rem 0.5rem',
            borderRadius: 6,
            border: '1px solid currentColor',
            whiteSpace: 'nowrap',
          }}
        >
          {done ? <Check size={12} /> : <Clock size={12} />}
          <span>{label}</span>
        </div>
      </div>

      <div style={{ fontSize: '0.75rem', color: 'rgba(246, 247, 248, 0.6)', marginBottom: '0.75rem' }}>
        <div style={{ marginBottom: '0.25rem' }}>
          <span style={{ color: dim }}>One-time address: </span>
          <code style={{ wordBreak: 'break-all', fontSize: '0.6875rem' }}>{sweep.oneTimePublicKey}</code>
        </div>
        <div style={{ marginBottom: '0.25rem' }}>
          <span style={{ color: dim }}>Into your wallet: </span>
          <code style={{ wordBreak: 'break-all', fontSize: '0.6875rem' }}>{sweep.destinationContractAddress}</code>
        </div>
        {sweep.asset.issuer && (
          <div style={{ marginBottom: '0.25rem' }}>
            <span style={{ color: dim }}>Issuer: </span>
            <code style={{ wordBreak: 'break-all', fontSize: '0.6875rem' }}>{sweep.asset.issuer}</code>
          </div>
        )}
        {!done && (
          <div style={{ marginBottom: '0.25rem' }}>
            <span style={{ color: dim }}>Sender's key: </span>
            <code style={{ wordBreak: 'break-all', fontSize: '0.6875rem' }}>{sweep.ephemeralPublicKey}</code>
          </div>
        )}
        {sweep.txHash && (
          <div style={{ marginBottom: '0.25rem' }}>
            <span style={{ color: dim }}>{done ? 'Sweep transaction: ' : 'Transaction: '}</span>
            <code style={{ wordBreak: 'break-all', fontSize: '0.6875rem' }}>{sweep.txHash}</code>
          </div>
        )}
        {sweep.status === 'failed' && sweep.error && (
          <div style={{ color: '#f87171', marginTop: '0.375rem', wordBreak: 'break-word' }}>{sweep.error}</div>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
        <p style={{ margin: 0, fontSize: '0.75rem', color: dim, lineHeight: 1.4 }}>
          {done
            ? 'The 1 XLM reserve stays at the one-time address.'
            : waiting
              ? 'Sweeping now skips the delay, so the payment and the sweep can be matched by time.'
              : 'The fee and the account reserve stay at the one-time address.'}
        </p>
        {sweep.status === 'failed' ? (
          <button
            type="button"
            onClick={() => onSweep(true)}
            disabled={busy}
            className="btn-secondary"
            style={{ fontSize: '0.75rem', padding: '0.375rem 0.75rem', width: 'auto', whiteSpace: 'nowrap', display: 'flex', gap: '0.25rem', alignItems: 'center' }}
          >
            <RotateCcw size={12} />
            {busy ? 'Retrying' : 'Retry'}
          </button>
        ) : sweep.status === 'pending' ? (
          <button
            type="button"
            onClick={() => onSweep(true)}
            disabled={busy}
            className="btn-secondary"
            style={{ fontSize: '0.75rem', padding: '0.375rem 0.75rem', width: 'auto', whiteSpace: 'nowrap' }}
          >
            {busy ? 'Sweeping' : 'Sweep now'}
          </button>
        ) : done ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss swept payment"
            className="btn-secondary"
            style={{ fontSize: '0.75rem', padding: '0.375rem 0.75rem', width: 'auto', whiteSpace: 'nowrap', display: 'flex', gap: '0.25rem', alignItems: 'center' }}
          >
            <X size={12} />
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  )
}
