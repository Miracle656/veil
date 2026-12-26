'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { SetUpElsewhere } from '@/components/SetUpElsewhere'
import { EverythingApproved, MoneyThatLeaves, label, mono, whatItTakes } from '@/components/WhatItDoes'
import { useSessionWallet } from '@/hooks/useSessionWallet'
import { useWalletSetup } from '@/hooks/useWalletSetup'
import { requirePasskey } from '@/lib/passkeyAuth'
import {
  getWalletConnectClient,
  getWalletConnectSessions,
  handleSignXdrRequest,
  readRequest,
  type RequestReading,
} from '@/lib/walletConnect'
import { isNotFromHere } from '@/lib/walletSetup'

/** What is on the sheet: what the request does, as read from the network, or why this wallet does not sign it. */
type Asked = { is: 'reading' } | { is: 'refused'; why: string } | RequestReading

function getRequestId(event: any): number {
  return Number(event?.id ?? event?.params?.request?.id ?? 0)
}

export function WalletConnectApprovalModal() {
  const [isOpen, setIsOpen] = useState(false)
  const [request, setRequest] = useState<any | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const wallet = useSessionWallet()
  // Before the passkey: only the wallet's own contract approves for an app, and it may take no approval from this website.
  const setup = useWalletSetup(isOpen ? wallet : null)
  const elsewhere = isNotFromHere(setup) ? setup : null

  useEffect(() => {
    void getWalletConnectClient().catch(() => {})

    const onWalletConnectRequest = (event: Event) => {
      const customEvent = event as CustomEvent<any>
      setRequest(customEvent.detail ?? null)
      setError(null)
      setIsOpen(true)
    }

    window.addEventListener('wc:request', onWalletConnectRequest as EventListener)
    return () => {
      window.removeEventListener('wc:request', onWalletConnectRequest as EventListener)
    }
  }, [])

  // Read before anything can be approved, so that what is approved is what is on the sheet.
  const [asked, setAsked] = useState<Asked>({ is: 'reading' })
  useEffect(() => {
    if (!request) return
    let here = true
    setAsked({ is: 'reading' })
    readRequest(request)
      .then((reading) => { if (here) setAsked(reading) })
      .catch((err: unknown) => { if (here) setAsked({ is: 'refused', why: err instanceof Error ? err.message : String(err) }) })
    return () => { here = false }
  }, [request])

  const dappMetadata = useMemo(() => {
    if (!request?.topic) return null
    const session = getWalletConnectSessions().find((item) => item.topic === request.topic)
    return session?.peer ?? null
  }, [request])

  const dappName = dappMetadata?.name || 'Unknown dApp'
  const dappIcon = dappMetadata?.icons?.[0]

  const closeModal = useCallback(() => {
    setIsOpen(false)
    setRequest(null)
    setError(null)
  }, [])

  const handleApprove = useCallback(async () => {
    if (!request || asked.is === 'reading' || asked.is === 'refused') return
    setIsSubmitting(true)
    setError(null)
    try {
      await requirePasskey()
      await handleSignXdrRequest(request, asked.is === 'call' ? asked.digest : undefined)
      closeModal()
    } catch (approveError: unknown) {
      const message = approveError instanceof Error ? approveError.message : String(approveError)
      setError(message || 'Failed to approve request.')
    } finally {
      setIsSubmitting(false)
    }
  }, [asked, closeModal, request])

  const handleReject = useCallback(async () => {
    if (!request) return
    setIsSubmitting(true)
    setError(null)
    try {
      const client = await getWalletConnectClient()
      await client.respondSessionRequest({
        topic: request.topic,
        response: {
          id: getRequestId(request),
          jsonrpc: '2.0',
          error: {
            code: 4001,
            message: 'User rejected',
          },
        },
      })
      closeModal()
    } catch (rejectError: unknown) {
      const message = rejectError instanceof Error ? rejectError.message : String(rejectError)
      setError(message || 'Failed to reject request.')
    } finally {
      setIsSubmitting(false)
    }
  }, [closeModal, request])

  if (!isOpen || !request) return null

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        background: 'rgba(0, 0, 0, 0.72)',
        display: 'flex',
        alignItems: 'flex-end',
      }}
    >
      <div
        className="card"
        role="dialog"
        aria-modal="true"
        aria-label="WalletConnect transaction approval"
        style={{
          width: '100%',
          borderBottomLeftRadius: 0,
          borderBottomRightRadius: 0,
          maxHeight: '85dvh',
          overflowY: 'auto',
        }}
      >
        <h3 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.25rem', marginBottom: '1rem' }}>
          Transaction approval
        </h3>

        <div className="card-md" style={{ marginBottom: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            {dappIcon ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={dappIcon} alt={dappName} width={40} height={40} style={{ borderRadius: '999px' }} />
            ) : (
              <div style={{
                width: 40,
                height: 40,
                borderRadius: '999px',
                border: '1px solid var(--line)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent)',
                fontWeight: 700,
              }}>
                {dappName.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div>
              <p style={{ fontSize: '0.95rem', fontWeight: 600 }}>{dappName}</p>
              <p style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
                WalletConnect request
              </p>
            </div>
          </div>
        </div>

        <div className="card-md" style={{ marginBottom: '1rem', display: 'grid', gap: '0.75rem' }}>
          {asked.is === 'reading' && <p role="status">Checking what {dappName} is asking for…</p>}

          {asked.is === 'refused' && (
            <>
              <p style={{ fontWeight: 600 }}>Veil does not sign this</p>
              <p role="alert" style={{ fontSize: '0.9rem', wordBreak: 'break-word' }}>{asked.why}</p>
            </>
          )}

          {asked.is === 'question' && <p>{dappName} asks for your wallet&apos;s address and network. Nothing is signed.</p>}

          {asked.is === 'message' && (
            <>
              <p style={{ fontWeight: 600 }}>Sign a message</p>
              <p style={label}>This is the whole message. Your signature says that you agree with it.</p>
              <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{asked.text}</p>
            </>
          )}

          {asked.is === 'call' && (
            <>
              <div>
                <p style={label}>Contract</p>
                <p style={mono}>{asked.contract}</p>
              </div>
              <div>
                <p style={label}>Action</p>
                <p style={mono}>{asked.method}({asked.args.join(', ')})</p>
              </div>
              <p style={{ fontWeight: 600 }}>
                {whatItTakes(asked.movements.length > 0, asked.approvals)}
              </p>
              <MoneyThatLeaves movements={asked.movements} />
              <EverythingApproved approvals={asked.approvals} open />
            </>
          )}
        </div>

        {elsewhere && (
          <div style={{ marginBottom: '1rem' }}>
            <SetUpElsewhere setup={elsewhere} cannot="this cannot be approved on this website" />
          </div>
        )}

        <div style={{ display: 'grid', gap: '0.625rem' }}>
          {!elsewhere && asked.is !== 'refused' && (
            <button className="btn-gold" onClick={handleApprove} disabled={isSubmitting || asked.is === 'reading' || (wallet !== null && setup === 'reading')}>
              {isSubmitting ? 'Approving...' : 'Approve'}
            </button>
          )}
          <button className="btn-ghost" onClick={handleReject} disabled={isSubmitting}>
            Reject
          </button>
        </div>

        {error && (
          <p style={{ marginTop: '0.875rem', color: 'var(--up)', fontSize: '0.8125rem' }}>
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
