'use client'

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { getFeePayerKeypair } from '@/lib/passkeySigner'
import type { IndexerFreshness } from '@/lib/nfts'
import { fetchOwnedVeilIans } from '@/lib/veilIansOwned'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import {
  fetchWalletNFTs,
  formatTokenId,
  truncateAddress,
  FIXTURE_NFTS,
  IndexerNotConfiguredError,
  type NFTItem,
} from '@/lib/nfts'
import { NFTTransferModal } from '@/components/NFTTransferModal'
import { explorerNetworkSegment } from '@/lib/about'

/** State simulators help while building the gallery; users should never see them. */
const IS_DEV = process.env.NODE_ENV !== 'production'

export default function NFTGalleryPage() {
  const router = useRouter()
  useInactivityLock()

  const [walletAddress, setWalletAddress] = useState<string | null>(null)
  const [nfts, setNfts] = useState<NFTItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // A missing indexer and an unreachable one need different words and a
  // different button: retrying a URL that was never set will never succeed.
  const [errorKind, setErrorKind] = useState<'unconfigured' | 'fetch'>('fetch')
  const [searchQuery, setSearchQuery] = useState('')
  const [filterType, setFilterType] = useState<'all' | 'fixtures' | 'onchain'>('all')
  const [simulateEmpty, setSimulateEmpty] = useState(false)
  const [simulateError, setSimulateError] = useState(false)
  const [selectedNFT, setSelectedNFT] = useState<NFTItem | null>(null)
  const [transferNFT, setTransferNFT] = useState<NFTItem | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [showRawJson, setShowRawJson] = useState(false)
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({})
  // Not an error and not a result: the indexer answered, and told us its answer
  // is not current. An empty gallery means nothing until this is null.
  const [freshness, setFreshness] = useState<IndexerFreshness | null>(null)
  // The button on each card that opens its details, by NFT id, so the focus
  // can go back to the right card when the details close.
  const nameButtons = useRef(new Map<string, HTMLButtonElement>())
  const closeDetailsButton = useRef<HTMLButtonElement | null>(null)

  // Load wallet session
  useEffect(() => {
    // Namespaced per network: testnet and mainnet must not read each other's
    // wallet, which raw localStorage would let them do.
    const stored =
      walletSession.getItem('invisible_wallet_address') ||
      walletLocal.getItem('invisible_wallet_address')
    if (stored) {
      setWalletAddress(stored)
    }
  }, [])

  // Load NFTs
  const loadData = useCallback(async () => {
    setLoading(true)
    setError(null)
    setErrorKind('fetch')
    setFreshness(null)
    try {
      if (simulateError) {
        throw new Error('Wraith Indexer API request failed (503 Service Unavailable)')
      }
      if (!walletAddress) {
        setNfts([])
        return
      }

      // Both accounts, not just the contract.
      //
      // A Veil wallet is two addresses: the `C…` contract and the `G…`
      // fee-payer. Which one ends up holding a token is not a detail the owner
      // chose — a wallet bound to another platform cannot sign here at all, so
      // its purchases are made by, and land on, the fee-payer. Asking only the
      // contract told the buyer of the first Veil-ian that they owned nothing,
      // minutes after the chain recorded that they did.
      let feePayer: string | null = null
      try {
        feePayer = getFeePayerKeypair().publicKey()
      } catch {
        feePayer = null
      }

      const addresses = feePayer && feePayer !== walletAddress
        ? [walletAddress, feePayer]
        : [walletAddress]

      // One failing account must not blank the other: a token that is really
      // held should still be shown when the other lookup is the thing that
      // broke. An outright failure is only reported when nothing answered.
      let staleMeta: IndexerFreshness | null = null
      const results = await Promise.allSettled([
        ...addresses.map((a) => fetchWalletNFTs(a, { onStale: (m) => { staleMeta = m } })),
        // Veil's own collection, read from the contract rather than the
        // indexer. See `lib/veilIansOwned.ts`: for twenty tokens with a known
        // address, asking the chain is both cheaper and the only answer that
        // cannot be stale.
        ...addresses.map((a) => fetchOwnedVeilIans(a)),
      ])
      setFreshness(staleMeta)
      // Same token from two sources is one token. Keyed by contract and id
      // rather than by `id`, which is only unique within one indexer answer.
      const seen = new Set<string>()
      const items: NFTItem[] = []
      for (const r of results) {
        if (r.status !== 'fulfilled') continue
        for (const item of r.value) {
          const key = `${item.contractId}:${item.tokenId}`
          if (seen.has(key)) continue
          seen.add(key)
          items.push(item)
        }
      }

      // Report a failure only when there is nothing to show for it. One source
      // failing while another found tokens is not worth an error screen over
      // the tokens it found — and a token read from the chain is no less real
      // for the indexer having been down when it was read.
      if (items.length === 0) {
        const failed = results.find((r) => r.status === 'rejected')
        if (failed) throw (failed as PromiseRejectedResult).reason
      }

      setNfts(items)
    } catch (err: unknown) {
      if (err instanceof IndexerNotConfiguredError) setErrorKind('unconfigured')
      setError(err instanceof Error ? err.message : 'Failed to query CAP-46 token balances from Wraith indexer.')
      setNfts([])
    } finally {
      setLoading(false)
    }
  }, [walletAddress, simulateError])

  useEffect(() => {
    loadData()
  }, [loadData])

  const closeDetails = useCallback(() => {
    setSelectedNFT(null)
    setShowRawJson(false)
  }, [])

  // The details window: the focus goes to its close button when it opens, and
  // back to the card's button when it closes, however it was closed.
  const openDetailsId = selectedNFT?.id ?? null
  useEffect(() => {
    if (!openDetailsId) return
    const buttons = nameButtons.current
    closeDetailsButton.current?.focus()
    return () => {
      buttons.get(openDetailsId)?.focus()
    }
  }, [openDetailsId])

  // Escape closes the details, but not while the transfer window is open on
  // top of them: that key then belongs to the window in front.
  const transferOpen = transferNFT !== null
  useEffect(() => {
    if (!openDetailsId || transferOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      closeDetails()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [openDetailsId, transferOpen, closeDetails])

  // Copy helper
  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 2000)
  }

  // Filtered NFTs list
  const filteredNFTs = useMemo(() => {
    if (simulateEmpty) return []

    return nfts.filter(nft => {
      // Filter tab
      if (filterType === 'fixtures' && !nft.isFixture) return false
      if (filterType === 'onchain' && nft.isFixture) return false

      // Search query
      if (!searchQuery.trim()) return true
      const q = searchQuery.toLowerCase().trim()
      const matchName = nft.name.toLowerCase().includes(q)
      const matchSymbol = (nft.symbol || '').toLowerCase().includes(q)
      const matchCollection = (nft.collectionName || '').toLowerCase().includes(q)
      const matchContract = nft.contractId.toLowerCase().includes(q)
      const matchTokenId = String(nft.tokenId).toLowerCase().includes(q)

      return matchName || matchSymbol || matchCollection || matchContract || matchTokenId
    })
  }, [nfts, searchQuery, filterType, simulateEmpty])

  return (
    <div className="wallet-shell" style={{ minHeight: '100vh', background: 'var(--near-black)' }}>
      {/* ── Header ── */}
      <header className="wallet-nav" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '1rem 1.5rem', borderBottom: '1px solid var(--line)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <button
            onClick={() => router.push('/dashboard')}
            style={{
              background: 'var(--field)',
              border: '1px solid var(--line)',
              borderRadius: '8px',
              color: 'var(--fg)',
              padding: '0.5rem',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'background 150ms var(--ease)',
            }}
            title="Back to Dashboard"
            aria-label="Back to Dashboard"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="19" y1="12" x2="5" y2="12" />
              <polyline points="12 19 5 12 12 5" />
            </svg>
          </button>
          <div>
            <span style={{ fontFamily: 'Anton, Impact, sans-serif', fontSize: '1.25rem', letterSpacing: '0.08em', color: 'var(--accent)', userSelect: 'none' }}>
              VEIL
            </span>
            <span style={{ fontSize: '0.75rem', color: 'var(--muted)', marginLeft: '0.5rem', padding: '0.15rem 0.5rem', background: 'rgba(253,218,36,0.1)', border: '1px solid rgba(253,218,36,0.25)', borderRadius: '4px', fontFamily: 'Inconsolata, monospace' }}>
              CAP-46
            </span>
          </div>
        </div>

        {walletAddress && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span className="address-chip" style={{ fontSize: '0.8125rem', color: 'var(--muted)' }}>
              {truncateAddress(walletAddress)}
            </span>
          </div>
        )}
      </header>

      {/* ── Main Content ── */}
      <main className="wallet-main" style={{ maxWidth: '1100px', margin: '0 auto', padding: '2rem 1.5rem 4rem' }}>
        {/* Title & Banner */}
        <div style={{ marginBottom: '2rem', display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: '1rem' }}>
          <div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.25rem 0.75rem', marginBottom: '0.375rem' }}>
              <h1 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '2rem', color: 'var(--fg)' }}>
                NFT Gallery
              </h1>
              <span style={{ background: 'linear-gradient(135deg, var(--teal), var(--navy))', color: '#FFF', fontSize: '0.75rem', fontWeight: 600, padding: '0.2rem 0.6rem', borderRadius: '12px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Soroban Standard
              </span>
            </div>
            <p style={{ fontSize: '0.875rem', color: 'var(--muted)', maxWidth: '600px' }}>
              Detecting CAP-46 smart contract non-fungible tokens in your wallet. Renders metadata, media assets, and trait attributes indexed via Wraith & Soroban RPC.
            </p>
          </div>

          {/* Retry, plus state simulators that exist only in development. */}
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
            {IS_DEV && <button
              onClick={() => {
                const nextState = !simulateError
                setSimulateError(nextState)
                if (nextState) setSimulateEmpty(false)
              }}
              style={{
                fontSize: '0.8125rem',
                fontWeight: 500,
                padding: '0.5rem 0.875rem',
                borderRadius: '8px',
                background: simulateError ? 'rgba(239,68,68,0.15)' : 'var(--field)',
                border: `1px solid ${simulateError ? '#EF4444' : 'var(--line)'}`,
                color: simulateError ? '#FCA5A5' : 'var(--fg)',
                cursor: 'pointer',
                transition: 'all 150ms var(--ease)',
              }}
              title="Toggle error state for testing AC"
            >
              {simulateError ? '⚠ Error Mode Active' : 'Simulate Error State'}
            </button>}
            {IS_DEV && <button
              onClick={() => {
                const nextState = !simulateEmpty
                setSimulateEmpty(nextState)
                if (nextState) setSimulateError(false)
              }}
              style={{
                fontSize: '0.8125rem',
                fontWeight: 500,
                padding: '0.5rem 0.875rem',
                borderRadius: '8px',
                background: simulateEmpty ? 'rgba(253,218,36,0.15)' : 'var(--field)',
                border: `1px solid ${simulateEmpty ? 'var(--accent)' : 'var(--line)'}`,
                color: simulateEmpty ? 'var(--accent)' : 'var(--fg)',
                cursor: 'pointer',
                transition: 'all 150ms var(--ease)',
              }}
              title="Toggle empty state mode for testing"
            >
              {simulateEmpty ? '✦ Empty Mode Active' : 'Simulate Empty State'}
            </button>}
            <button
              onClick={loadData}
              disabled={loading}
              style={{
                fontSize: '0.8125rem',
                padding: '0.5rem 0.75rem',
                borderRadius: '8px',
                background: 'var(--field)',
                border: '1px solid var(--line)',
                color: 'var(--fg)',
                cursor: 'pointer',
              }}
              title="Refresh NFTs"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ animation: loading ? 'spin 1s linear infinite' : 'none' }}>
                <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
              </svg>
            </button>
          </div>
        </div>

        {/* ── Search & Filter Controls ── */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', marginBottom: '2rem', alignItems: 'center', justifyContent: 'space-between' }}>
          {/* Search box */}
          <div style={{ flex: '1 1 280px', position: 'relative' }}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ position: 'absolute', left: '1rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--muted)' }}
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              aria-label="Search NFTs by name, symbol, or contract ID"
              placeholder="Search by NFT name, symbol, or contract ID..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="input-field"
              style={{
                width: '100%',
                paddingLeft: '2.5rem',
                paddingRight: '1rem',
                paddingTop: '0.625rem',
                paddingBottom: '0.625rem',
                borderRadius: '10px',
                fontSize: '0.875rem',
                background: 'var(--field)',
                border: '1px solid var(--line)',
                color: 'var(--fg)',
                outline: 'none',
              }}
            />
          </div>

          {/* Filter Pills */}
          <div style={{ display: 'flex', gap: '0.5rem', background: 'var(--card)', padding: '0.25rem', borderRadius: '10px', border: '1px solid var(--line)' }}>
            {(['all', 'fixtures', 'onchain'] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setFilterType(tab)}
                style={{
                  padding: '0.4rem 0.875rem',
                  fontSize: '0.8125rem',
                  fontWeight: 500,
                  borderRadius: '8px',
                  background: filterType === tab ? 'var(--field)' : 'transparent',
                  color: filterType === tab ? 'var(--accent)' : 'var(--muted)',
                  border: filterType === tab ? '1px solid var(--line)' : 'none',
                  cursor: 'pointer',
                  textTransform: 'capitalize',
                  transition: 'all 120ms var(--ease)',
                }}
              >
                {tab === 'all' ? 'All NFTs' : tab === 'fixtures' ? 'Fixtures' : 'On-Chain'}
              </button>
            ))}
          </div>
        </div>

        {/* ── Loading Skeleton ── */}
        {loading ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '1.5rem' }}>
            {[1, 2, 3].map(i => (
              <div
                key={i}
                className="skeleton"
                style={{ height: '380px', borderRadius: '16px', border: '1px solid var(--line)' }}
              />
            ))}
          </div>
        ) : error ? (
          /* ── Distinct Error State ── */
          <div
            data-testid="nft-error-state"
            style={{
              textAlign: 'center',
              padding: '3.5rem 2rem',
              background: 'rgba(239, 68, 68, 0.05)',
              border: '1px solid rgba(239, 68, 68, 0.25)',
              borderRadius: '20px',
              maxWidth: '580px',
              margin: '2rem auto',
            }}
          >
            <div
              style={{
                width: '60px',
                height: '60px',
                margin: '0 auto 1.25rem',
                borderRadius: '50%',
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#EF4444',
              }}
            >
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>
            <h3 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.375rem', marginBottom: '0.5rem', color: '#FCA5A5' }}>
              {errorKind === 'unconfigured' ? 'No NFT indexer configured' : 'Unable to Fetch CAP-46 NFTs'}
            </h3>
            <p style={{ fontSize: '0.875rem', color: 'var(--muted)', marginBottom: '1.75rem', lineHeight: 1.6 }}>
              {error}
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '1rem' }}>
              {errorKind === 'fetch' && <button
                onClick={() => {
                  setSimulateError(false)
                  loadData()
                }}
                style={{
                  fontSize: '0.875rem',
                  fontWeight: 600,
                  padding: '0.625rem 1.5rem',
                  borderRadius: '10px',
                  background: '#EF4444',
                  color: '#FFF',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  transition: 'opacity 150ms var(--ease)',
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
                </svg>
                Retry Fetching
              </button>}
            </div>
          </div>
        ) : filteredNFTs.length === 0 ? (
          /* ── Empty State ── */
          <div
            style={{
              textAlign: 'center',
              padding: '4rem 2rem',
              background: 'var(--card)',
              border: '1px dashed var(--line)',
              borderRadius: '20px',
              maxWidth: '560px',
              margin: '2rem auto',
            }}
          >
            <div
              style={{
                width: '64px',
                height: '64px',
                margin: '0 auto 1.5rem',
                borderRadius: '50%',
                background: 'rgba(253,218,36,0.1)',
                border: '1px solid rgba(253,218,36,0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent)',
              }}
            >
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </div>
            <h3 style={{ fontFamily: 'Lora, Georgia, serif', fontSize: '1.375rem', marginBottom: '0.5rem', color: 'var(--fg)' }}>
              {/* An indexer that is not running has not told us the wallet is
                  empty. It has told us nothing, and the two must not share a
                  headline — this one said "No NFTs Found" to the owner of a
                  token the chain had already recorded. */}
              {freshness && !freshness.running
                ? 'Collectibles cannot be listed right now'
                : freshness
                ? 'This list may be out of date'
                : 'No CAP-46 NFTs Found'}
            </h3>
            <p style={{ fontSize: '0.875rem', color: 'var(--muted)', marginBottom: '1.75rem', lineHeight: 1.6 }}>
              {freshness && !freshness.running
                ? 'The indexer for this network is not running, so nothing can be listed — including tokens you do hold. Your tokens are safe: ownership lives on Stellar, and this page only reads a cache of it.'
                : freshness
                ? `The indexer is behind the chain${freshness.asOfLedger ? `, last current at ledger ${freshness.asOfLedger.toLocaleString()}` : ''}. Anything bought recently may not appear yet.`
                : simulateEmpty
                ? 'Simulated empty state mode is active. Tap below or turn off the toggle to display fixture NFTs.'
                : searchQuery
                ? `No NFTs matching "${searchQuery}". Try clearing your search query.`
                : 'This wallet address currently holds no CAP-46 non-fungible token balances.'}
            </p>

            <div style={{ display: 'flex', justifyContent: 'center', gap: '1rem' }}>
              {simulateEmpty && (
                <button
                  className="btn-gold"
                  onClick={() => setSimulateEmpty(false)}
                  style={{ fontSize: '0.875rem', padding: '0.625rem 1.5rem' }}
                >
                  Show Fixture NFTs
                </button>
              )}
              {searchQuery && (
                <button
                  className="btn-ghost"
                  onClick={() => setSearchQuery('')}
                  style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem' }}
                >
                  Clear Search
                </button>
              )}
            </div>
          </div>
        ) : (
          /* ── NFT Cards Grid ── */
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: '1.5rem' }}>
            {filteredNFTs.map(nft => (
              <div
                key={nft.id}
                onClick={() => setSelectedNFT(nft)}
                style={{
                  background: 'var(--card)',
                  border: '1px solid var(--line)',
                  borderRadius: '16px',
                  overflow: 'hidden',
                  cursor: 'pointer',
                  transition: 'all 200ms var(--ease)',
                  display: 'flex',
                  flexDirection: 'column',
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.borderColor = 'rgba(253, 218, 36, 0.4)'
                  e.currentTarget.style.transform = 'translateY(-4px)'
                  e.currentTarget.style.boxShadow = '0 12px 24px -10px rgba(0,0,0,0.5)'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.borderColor = 'var(--line)'
                  e.currentTarget.style.transform = 'none'
                  e.currentTarget.style.boxShadow = 'none'
                }}
              >
                {/* Image Media Box */}
                <div style={{ position: 'relative', width: '100%', aspectRatio: '1/1', background: 'var(--card)', overflow: 'hidden' }}>
                  {nft.image && !failedImages[nft.id] ? (
                    <Image
                      src={nft.image}
                      alt={nft.name}
                      fill
                      sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                      unoptimized
                      style={{ objectFit: 'cover' }}
                      onError={() => setFailedImages(prev => ({ ...prev, [nft.id]: true }))}
                    />
                  ) : (
                    /* Fallback Image Generator */
                    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(135deg, #1f1c2c, #928dab)', padding: '1rem', textAlign: 'center' }}>
                      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                      <span style={{ fontSize: '0.875rem', fontWeight: 600, marginTop: '0.5rem', color: '#FFF' }}>{nft.name}</span>
                    </div>
                  )}

                  {/* Top Badges */}
                  <div style={{ position: 'absolute', top: '0.75rem', left: '0.75rem', display: 'flex', gap: '0.5rem' }}>
                    <span style={{ background: 'rgba(15,15,15,0.85)', backdropFilter: 'blur(6px)', color: 'var(--accent)', fontSize: '0.75rem', fontWeight: 600, padding: '0.2rem 0.5rem', borderRadius: '6px', border: '1px solid rgba(253,218,36,0.3)' }}>
                      {formatTokenId(nft.tokenId)}
                    </span>
                  </div>

                  {nft.isFixture && (
                    <div style={{ position: 'absolute', top: '0.75rem', right: '0.75rem' }}>
                      <span style={{ background: 'rgba(0,167,181,0.85)', backdropFilter: 'blur(6px)', color: '#FFF', fontSize: '0.7rem', fontWeight: 600, padding: '0.2rem 0.5rem', borderRadius: '6px' }}>
                        Fixture NFT
                      </span>
                    </div>
                  )}
                </div>

                {/* Card Info */}
                <div style={{ padding: '1.25rem', flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                  <div>
                    {nft.collectionName && (
                      <p style={{ fontSize: '0.8125rem', color: 'var(--up)', fontWeight: 600, marginBottom: '0.25rem' }}>
                        {nft.collectionName}
                      </p>
                    )}
                    <h3 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.125rem', color: 'var(--fg)', marginBottom: '0.5rem', lineHeight: 1.3 }}>
                      {/* A real button, so the details open with the keyboard too.
                          It is styled to look like the plain name it replaces. */}
                      <button
                        type="button"
                        ref={el => {
                          if (el) nameButtons.current.set(nft.id, el)
                          else nameButtons.current.delete(nft.id)
                        }}
                        aria-haspopup="dialog"
                        onClick={e => {
                          e.stopPropagation()
                          setSelectedNFT(nft)
                        }}
                        style={{ background: 'none', border: 'none', padding: 0, margin: 0, font: 'inherit', color: 'inherit', textAlign: 'left', cursor: 'pointer' }}
                      >
                        {nft.name}
                      </button>
                    </h3>
                    <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.4, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', marginBottom: '1rem' }}>
                      {nft.description}
                    </p>
                  </div>

                  <div>
                    {/* Contract Address & Copy */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.4rem 0.6rem', background: 'var(--field)', borderRadius: '6px', marginBottom: '0.75rem' }}>
                      <span style={{ fontSize: '0.75rem', fontFamily: 'Inconsolata, monospace', color: 'var(--muted)' }}>
                        Contract: {truncateAddress(nft.contractId, 5, 5)}
                      </span>
                      <button
                        onClick={e => {
                          e.stopPropagation()
                          handleCopy(nft.contractId, nft.id)
                        }}
                        style={{ background: 'none', border: 'none', color: copiedId === nft.id ? 'var(--up)' : 'var(--muted)', cursor: 'pointer', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.2rem' }}
                        title="Copy contract ID"
                      >
                        {copiedId === nft.id ? 'Copied' : 'Copy'}
                      </button>
                    </div>

                    {/* Traits tags */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.375rem' }}>
                      {nft.attributes.slice(0, 3).map((attr, idx) => (
                        <span key={idx} style={{ fontSize: '0.7rem', background: 'var(--card)', color: 'var(--fg)', padding: '0.2rem 0.5rem', borderRadius: '4px', border: '1px solid var(--line)' }}>
                          <strong style={{ color: 'var(--accent)' }}>{attr.trait_type}:</strong> {attr.value}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* ── Detail View Modal ── */}
      {selectedNFT && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100,
            background: 'rgba(0, 0, 0, 0.8)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1.5rem',
          }}
          onClick={closeDetails}
        >
          {/* A div, not a <dialog> opened with showModal: that would sit above the transfer window. */}
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="nft-details-title"
            style={{
              background: '#141414',
              border: '1px solid var(--line)',
              borderRadius: '20px',
              maxWidth: '800px',
              width: '100%',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 25px 50px -12px rgba(0,0,0,0.7)',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ padding: '1.5rem 2rem', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <span style={{ fontSize: '0.8125rem', color: 'var(--up)', fontWeight: 600 }}>
                  {selectedNFT.collectionName || 'Soroban CAP-46 NFT'}
                </span>
                <h2 id="nft-details-title" style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.5rem', color: 'var(--fg)' }}>
                  {selectedNFT.name}
                </h2>
              </div>
              <button
                type="button"
                ref={closeDetailsButton}
                aria-label="Close details"
                onClick={closeDetails}
                style={{ background: 'var(--field)', border: 'none', color: 'var(--fg)', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', fontSize: '1.25rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                ✕
              </button>
            </div>

            <div style={{ padding: '2rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '2rem' }}>
              {/* Media Preview */}
              <div>
                <div style={{ position: 'relative', width: '100%', aspectRatio: '1/1', borderRadius: '12px', overflow: 'hidden', border: '1px solid var(--line)' }}>
                  {selectedNFT.image ? (
                    <Image
                      src={selectedNFT.image}
                      alt={selectedNFT.name}
                      fill
                      unoptimized
                      style={{ objectFit: 'cover' }}
                    />
                  ) : (
                    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', background: 'var(--field)', padding: '1rem', textAlign: 'center' }}>
                      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                      <span style={{ fontSize: '0.8125rem', color: 'var(--muted)' }}>
                        This token publishes no image.
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Metadata Details */}
              <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div>
                  <h4 style={{ fontSize: '0.9375rem', fontWeight: 600, color: 'var(--fg)', marginBottom: '0.5rem' }}>
                    Description
                  </h4>
                  <p style={{ fontSize: '0.875rem', color: 'var(--muted)', lineHeight: 1.6, marginBottom: '1.5rem' }}>
                    {selectedNFT.description}
                  </p>

                  <h4 style={{ fontSize: '0.9375rem', fontWeight: 600, color: 'var(--fg)', marginBottom: '0.75rem' }}>
                    Contract properties
                  </h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1.5rem', background: 'var(--card)', padding: '1rem', borderRadius: '10px', border: '1px solid var(--line)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem' }}>
                      <span style={{ color: 'var(--muted)' }}>Standard</span>
                      <span style={{ color: 'var(--fg)', fontWeight: 600 }}>{selectedNFT.standard}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem' }}>
                      <span style={{ color: 'var(--muted)' }}>Token ID</span>
                      <span style={{ color: 'var(--fg)', fontWeight: 600 }}>{selectedNFT.tokenId}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem' }}>
                      <span style={{ color: 'var(--muted)' }}>Contract ID</span>
                      <span style={{ fontFamily: 'Inconsolata, monospace', color: 'var(--accent)' }}>{truncateAddress(selectedNFT.contractId, 6, 6)}</span>
                    </div>
                  </div>

                  {/* Attributes */}
                  <h4 style={{ fontSize: '0.9375rem', fontWeight: 600, color: 'var(--fg)', marginBottom: '0.75rem' }}>
                    Traits and attributes
                  </h4>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.5rem', marginBottom: '1.5rem' }}>
                    {selectedNFT.attributes.map((attr, idx) => (
                      <div key={idx} style={{ background: 'var(--field)', padding: '0.5rem 0.75rem', borderRadius: '8px', border: '1px solid var(--line)' }}>
                        <div style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase' }}>{attr.trait_type}</div>
                        <div style={{ fontSize: '0.8125rem', color: 'var(--fg)', fontWeight: 600, marginTop: '0.1rem' }}>{attr.value}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Raw JSON toggle */}
                <div>
                  <button
                    onClick={() => setShowRawJson(!showRawJson)}
                    style={{ background: 'none', border: 'none', color: 'var(--up)', fontSize: '0.8125rem', cursor: 'pointer', padding: 0, marginBottom: '0.75rem', fontWeight: 500 }}
                  >
                    {showRawJson ? '▼ Hide Raw Metadata' : '▶ View Raw JSON Metadata'}
                  </button>

                  {showRawJson && (
                    <pre style={{ background: '#000', padding: '1rem', borderRadius: '8px', fontSize: '0.75rem', color: '#00FFC8', overflowX: 'auto', maxHeight: '150px', marginBottom: '1rem', border: '1px solid var(--line)' }}>
                      {JSON.stringify(selectedNFT, null, 2)}
                    </pre>
                  )}

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.75rem' }}>
                    <button
                      type="button"
                      onClick={() => setTransferNFT(selectedNFT)}
                      style={{
                        padding: '0.625rem 1rem',
                        fontSize: '0.875rem',
                        fontWeight: 600,
                        background: 'var(--teal, #00FFC8)',
                        color: '#000',
                        border: 'none',
                        borderRadius: '8px',
                        cursor: 'pointer',
                      }}
                    >
                      Transfer Token
                    </button>
                    <a
                      href={`https://stellar.expert/explorer/${explorerNetworkSegment()}/contract/${selectedNFT.contractId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-ghost"
                      style={{ display: 'block', textAlign: 'center', padding: '0.625rem 1rem', fontSize: '0.875rem', textDecoration: 'none' }}
                    >
                      View Contract on Stellar Expert ↗
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── NFT Transfer Dialog with Name Consequence Warning ── */}
      <NFTTransferModal
        token={transferNFT}
        isOpen={Boolean(transferNFT)}
        onClose={() => setTransferNFT(null)}
        onTransfer={async () => {
          await loadData()
          setSelectedNFT(null)
          setTransferNFT(null)
        }}
      />
    </div>
  )
}
