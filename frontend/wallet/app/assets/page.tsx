'use client'

import { Pending, PendingRows } from '@/components/ui/primitives'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Horizon, Keypair } from '@stellar/stellar-sdk'

import { useInactivityLock } from '@/hooks/useInactivityLock'
import { depositAssets } from '@/lib/depositAddresses'
import { EMPTY_WALLET_MESSAGE, errorInWords, isHorizonNotFound } from '@/lib/horizonError'
import { getNetwork, getUsdcIssuer } from '@/lib/network'
import { requirePasskey } from '@/lib/passkeyAuth'
import { PasskeyCeremonyError, isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { emptyPoolLines, freedWith } from '@/lib/pools/list'
import {
  buildChangeTrustTx,
  canRemoveTrustline,
  getRemovalRefusalReason,
  hasTrustline,
  parseTrustlines,
  resolveAnchorAssets,
  type AnchorAsset,
  type HorizonBalanceLike,
  type Trustline,
} from '@/lib/trustlines'
import { submitClassic } from '@/lib/submitClassic'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import {
  calculateSpendableAfterTrustline,
  TRUSTLINE_RESERVE_COST_XLM,
  TRUSTLINE_RESERVE_EXPLANATION,
  spendableNativeXlm,
  type HorizonAccountLike,
} from '@/lib/reserves'

import {
  USDY_MAINNET_ISSUER,
  USDT0_MAINNET_ISSUER,
  getRegisteredAsset,
  isRegisteredIssuer,
  fetchAssetDisclosure,
} from '@/lib/assets'
import { fetchPrice } from '@/lib/fetchPrice'
import {
  ISSUER_TOML_TTL_MS,
  letterAvatar,
  loadRegisteredIssuerMetadata,
  type IssuerTomlMetadata,
} from '@/lib/issuerToml'

const Server = Horizon.Server
const network = getNetwork()

function getSignerSecret(): string | null {
  return (
    walletSession.getItem('veil_signer_secret') ||
    walletLocal.getItem('veil_signer_secret')
  )
}

type Status = { kind: 'idle' | 'busy' | 'error' | 'success'; message?: string }

export default function AssetsPage() {
  const router = useRouter()
  useInactivityLock()

  const server = useMemo(() => new Server(network.horizonUrl), [])

  const [signerAddress, setSignerAddress] = useState<string | null>(null)
  const [balances, setBalances] = useState<HorizonBalanceLike[]>([])
  const [unread, setUnread] = useState(true)
  const [spendableXlm, setSpendableXlm] = useState<string>('0')
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [prices, setPrices] = useState<Record<string, number | null>>({})
  const [issuerMeta, setIssuerMeta] = useState<Record<string, IssuerTomlMetadata>>({})
  const [issuerDisclosures, setIssuerDisclosures] = useState<Record<string, string | null>>({})
  const [usdt0Disclosure, setUsdt0Disclosure] = useState<string | null>(null)
  const [anchorDisclosures, setAnchorDisclosures] = useState<Record<string, string | null>>({})
  const [manualDisclosure, setManualDisclosure] = useState<string | null>(null)
  const disclosureCacheRef = useRef<Map<string, string | null>>(new Map())

  // Add-asset form
  const [domain, setDomain] = useState('')
  const [anchorAssets, setAnchorAssets] = useState<AnchorAsset[]>([])
  const [searching, setSearching] = useState(false)
  const [manualCode, setManualCode] = useState('')
  const [manualIssuer, setManualIssuer] = useState('')
  const [pendingAsset, setPendingAsset] = useState<{ code: string; issuer: string } | null>(null)

  const trustlines: Trustline[] = useMemo(() => parseTrustlines(balances), [balances])
  /** For each trustline, the XLM that comes back when it is removed: the empty lines of pools that use it go with it. */
  const comesBack = useMemo(() => trustlines.map((line) => freedWith(emptyPoolLines(balances, line).length)), [balances, trustlines])

  const metadataTargets = useMemo(() => {
    const targets = new Map<string, { code: string; issuer: string }>()
    for (const line of trustlines) {
      if (!isRegisteredIssuer(line.code, line.issuer)) continue
      targets.set(`${line.code}:${line.issuer}`, { code: line.code, issuer: line.issuer })
    }
    if (network.name === 'mainnet') {
      targets.set(`USDY:${USDY_MAINNET_ISSUER}`, { code: 'USDY', issuer: USDY_MAINNET_ISSUER })
      targets.set(`USDT0:${USDT0_MAINNET_ISSUER}`, { code: 'USDT0', issuer: USDT0_MAINNET_ISSUER })
    }
    return [...targets.values()]
  }, [trustlines])

  useEffect(() => {
    let cancelled = false
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    for (const target of metadataTargets) {
      const key = `${target.code}:${target.issuer}`
      const refresh = async () => {
        const meta = await loadRegisteredIssuerMetadata(target.code, target.issuer)
        if (cancelled || !meta) return
        setIssuerMeta((current) => ({ ...current, [key]: meta }))
        // Retry stale/offline results in a minute; fresh data refreshes at expiry.
        const delay = Math.max(60_000, (meta.fetchedAt ?? 0) + ISSUER_TOML_TTL_MS - Date.now())
        timers.set(key, setTimeout(() => void refresh(), delay))
      }
      void refresh()
    }
    return () => {
      cancelled = true
      timers.forEach(clearTimeout)
    }
  }, [metadataTargets])

  const loadAccount = useCallback(async () => {
    setLoading(true)
    try {
      const secret = getSignerSecret()
      if (!secret) {
        setStatus({ kind: 'error', message: 'Wallet is locked. Unlock it to manage assets.' })
        setLoading(false)
        return
      }
      const pubKey = Keypair.fromSecret(secret).publicKey()
      setSignerAddress(pubKey)
      const account = await server.loadAccount(pubKey)
      const rawBalances = account.balances as unknown as HorizonBalanceLike[]
      setBalances(rawBalances)
      setUnread(false)
      setSpendableXlm(spendableNativeXlm(account as unknown as HorizonAccountLike))
      setLoading(false)

      const parsedLines = parseTrustlines(rawBalances)
      const priceMap: Record<string, number | null> = {}
      const disclosureMap: Record<string, string | null> = {}

      await Promise.all([
        ...parsedLines.map(async (line) => {
          priceMap[`${line.code}:${line.issuer}`] = await fetchPrice(line.code, line.issuer)
          if (disclosureCacheRef.current.has(line.issuer)) {
            const cached = disclosureCacheRef.current.get(line.issuer)
            if (cached) disclosureMap[line.issuer] = cached
          } else {
            const disc = await fetchAssetDisclosure(server, line.issuer)
            disclosureCacheRef.current.set(line.issuer, disc)
            if (disc) disclosureMap[line.issuer] = disc
          }
        }),
        (async () => {
          if (network.name === 'mainnet') {
            if (disclosureCacheRef.current.has(USDT0_MAINNET_ISSUER)) {
              setUsdt0Disclosure(disclosureCacheRef.current.get(USDT0_MAINNET_ISSUER) ?? null)
            } else {
              const disc = await fetchAssetDisclosure(server, USDT0_MAINNET_ISSUER)
              disclosureCacheRef.current.set(USDT0_MAINNET_ISSUER, disc)
              setUsdt0Disclosure(disc)
            }
          }
        })(),
      ])
      setPrices(priceMap)
      setIssuerDisclosures(disclosureMap)
    } catch (err) {
      // An account nothing has been sent to yet has been read: it holds nothing.
      const empty = isHorizonNotFound(err)
      if (empty) setUnread(false)
      setStatus({ kind: 'error', message: empty ? EMPTY_WALLET_MESSAGE : errorInWords(err) })
    } finally {
      setLoading(false)
    }
  }, [server])

  useEffect(() => {
    void loadAccount()
  }, [loadAccount])

  useEffect(() => {
    let cancelled = false
    const trimmed = manualIssuer.trim()
    if (/^G[A-Z2-7]{55}$/.test(trimmed)) {
      if (disclosureCacheRef.current.has(trimmed)) {
        setManualDisclosure(disclosureCacheRef.current.get(trimmed) ?? null)
      } else {
        void fetchAssetDisclosure(server, trimmed).then((disc) => {
          if (!cancelled) {
            disclosureCacheRef.current.set(trimmed, disc)
            setManualDisclosure(disc)
          }
        })
      }
    } else {
      setManualDisclosure(null)
    }
    return () => {
      cancelled = true
    }
  }, [manualIssuer, server])

  // Another page can open the question for an asset that Veil knows: /assets?add=EURC. Its issuer never comes from the link.
  const [asked, setAsked] = useState(false)
  /** They came from the form of a new deposit address, which needs the asset, and go back to it. */
  const [forAddress, setForAddress] = useState(false)
  useEffect(() => setForAddress(new URLSearchParams(window.location.search).get('back') === 'address'), [])
  useEffect(() => {
    if (asked || loading || unread) return
    setAsked(true)
    const code = new URLSearchParams(window.location.search).get('add')
    const known = depositAssets(network.name).find((asset) => asset.code === code && asset.event !== 'native')
    if (!known) return
    const issuer = known.event.split(':')[1]
    if (!hasTrustline(balances, known.code, issuer)) setPendingAsset({ code: known.code, issuer })
  }, [asked, loading, unread, balances])

  const submitChangeTrust = useCallback(
    async (code: string, issuer: string, remove: boolean) => {
      setStatus({ kind: 'busy', message: remove ? 'Removing trustline and reclaiming its XLM reserve…' : `Adding trustline and locking ${TRUSTLINE_RESERVE_COST_XLM} XLM reserve…` })
      try {
        await requirePasskey()
        const secret = getSignerSecret()
        if (!secret) throw new Error('Signing key not found. Unlock the wallet again.')

        const signer = Keypair.fromSecret(secret)
        const account = await server.loadAccount(signer.publicKey())
        const poolLines = remove ? emptyPoolLines(account.balances as unknown as HorizonBalanceLike[], { code, issuer }) : []
        const tx = buildChangeTrustTx({
          account,
          networkPassphrase: network.networkPassphrase,
          code,
          issuer,
          remove,
          poolLines,
        })
        tx.sign(signer)
        const hash = await submitClassic(server, tx)

        setStatus({
          kind: 'success',
          message: remove
            ? `Removed trustline for ${code}. ${freedWith(poolLines.length)} XLM reserve returned to your spendable balance! (Tx: ${hash.slice(0, 8)}…)`
            : `Now trusting ${code}. ${TRUSTLINE_RESERVE_COST_XLM} XLM locked as reserve. (Tx: ${hash.slice(0, 8)}…)`,
        })
        setPendingAsset(null)
        await loadAccount()
      } catch (err) {
        // Dismissing the prompt changes nothing on chain, so it is not an
        // error state on the trustline screen either.
        if (isPasskeyCancellation(err)) {
          setStatus({ kind: 'idle' })
          return
        }
        setStatus({
          kind: 'error',
          message: err instanceof PasskeyCeremonyError ? err.message : errorInWords(err),
        })
      }
    },
    [server, loadAccount],
  )

  const handleSearch = useCallback(async () => {
    setSearching(true)
    setAnchorAssets([])
    setAnchorDisclosures({})
    setStatus({ kind: 'idle' })
    try {
      const assets = await resolveAnchorAssets(domain)
      setAnchorAssets(assets)
      if (assets.length === 0) {
        setStatus({ kind: 'error', message: `No assets found in ${domain || 'that domain'}'s stellar.toml.` })
      } else {
        const discMap: Record<string, string | null> = {}
        await Promise.all(
          assets.map(async (asset) => {
            if (disclosureCacheRef.current.has(asset.issuer)) {
              const cached = disclosureCacheRef.current.get(asset.issuer)
              if (cached) discMap[asset.issuer] = cached
            } else {
              const disc = await fetchAssetDisclosure(server, asset.issuer)
              disclosureCacheRef.current.set(asset.issuer, disc)
              if (disc) discMap[asset.issuer] = disc
            }
          }),
        )
        setAnchorDisclosures(discMap)
      }
    } catch (err) {
      setStatus({ kind: 'error', message: `Could not read stellar.toml: ${errorMessage(err)}` })
    } finally {
      setSearching(false)
    }
  }, [domain, server])

  const handleManualAdd = useCallback(() => {
    const code = manualCode.trim().toUpperCase()
    const issuer = manualIssuer.trim()
    if (!code || !issuer) {
      setStatus({ kind: 'error', message: 'Enter both an asset code and issuer address.' })
      return
    }
    setPendingAsset({ code, issuer })
  }, [manualCode, manualIssuer])

  const busy = status.kind === 'busy'
  // The issuer the rest of the app already uses, rather than a constant typed
  // here — it is network-aware, so this card is correct on testnet too.
  const usdcIssuer = getUsdcIssuer()
  const hasUsdc = hasTrustline(balances, 'USDC', usdcIssuer)
  const hasUsdy = hasTrustline(balances, 'USDY', USDY_MAINNET_ISSUER)
  const hasUsdt0 = hasTrustline(balances, 'USDT0', USDT0_MAINNET_ISSUER)
  const usdyImpact = calculateSpendableAfterTrustline(spendableXlm, 1)
  const pendingImpact = pendingAsset ? calculateSpendableAfterTrustline(spendableXlm, 1) : null

  return (
    <div className="wallet-shell">
      <nav className="wallet-nav">
        <button onClick={() => router.push('/dashboard')} style={backButtonStyle}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Dashboard
        </button>
        <p style={navTitleStyle}>Assets</p>
        <button onClick={() => void loadAccount()} title="Refresh" style={{ ...backButtonStyle, color: 'var(--muted)' }}>
          Refresh
        </button>
      </nav>

      <main className="wallet-main">
        <div style={{ marginBottom: '1.5rem' }}>
          <h1 style={headingStyle}>Manage the assets you hold</h1>
          <p style={{ color: 'var(--muted)', fontSize: '0.875rem', lineHeight: 1.6, maxWidth: 460 }}>
            Classic Stellar assets need a trustline before they can be received. {TRUSTLINE_RESERVE_EXPLANATION}
          </p>
          <div style={{ marginTop: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '0.5rem', background: 'var(--field)', padding: '0.375rem 0.75rem', borderRadius: '0.5rem', fontSize: '0.8125rem', color: 'var(--fg)' }}>
            <span style={{ color: 'var(--muted)' }}>Spendable XLM:</span>
            <strong>{!unread ? `${spendableXlm} XLM` : loading ? <Pending label="Reading your balance" /> : '—'}</strong>
          </div>
        </div>

        {status.message && (
          <div
            className="card"
            role={status.kind === 'error' ? 'alert' : undefined}
            style={{
              marginBottom: '1rem',
              borderColor: status.kind === 'error' ? 'rgba(229,72,77,0.4)' : 'rgba(0,167,181,0.24)',
              background: status.kind === 'error' ? 'rgba(229,72,77,0.07)' : 'rgba(0,167,181,0.06)',
            }}
          >
            <p style={{ fontSize: '0.875rem', color: 'var(--fg)' }}>{status.message}</p>
            {status.kind === 'success' && forAddress && (
              <p style={{ marginTop: '0.75rem' }}><Link href="/receive/addresses" className="veil-btn veil-btn--sm">Back to your deposit address</Link></p>
            )}
          </div>
        )}

        {/* USDC first, and with a button at all.

            This page offered one-click trustlines for USDY and USDT0 and
            nothing for USDC — the asset cash-out settles in, the one the
            platform fee is denominated in, and the one a Nigerian user actually
            wants. It was reachable only by typing a 56-character issuer into
            the manual form at the bottom, which nobody has memorised: in
            practice that means pasting an address from a search result, which
            is exactly how someone ends up trusting a counterfeit USDC. */}
        {!hasUsdc && !loading && (
          <section className="card" style={{ marginBottom: '2rem', padding: '1.25rem', borderColor: 'rgba(38,111,214,0.3)', background: 'rgba(38,111,214,0.05)' }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
              <RegisteredAssetMark code="USDC" meta={issuerMeta[`USDC:${usdcIssuer}`]} />
              <div style={{ minWidth: 0 }}>
                <h2 style={{ ...sectionHeadingStyle, color: '#2775CA' }}>USDC (Circle)</h2>
                <p style={{ color: 'var(--muted)', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
                  The dollar stablecoin Veil cashes out to naira in, and the one most senders will pay you in. Adding the trustline locks <strong>0.5 XLM</strong> of refundable reserve, returned if you ever remove it.
                </p>
                {issuerMeta[`USDC:${usdcIssuer}`]?.description ? (
                  <p style={{ ...clampedNoteStyle, marginBottom: '0.75rem' }}>
                    {issuerMeta[`USDC:${usdcIssuer}`].description}
                  </p>
                ) : null}
              </div>
            </div>
            <button
              onClick={() => setPendingAsset({ code: 'USDC', issuer: usdcIssuer })}
              disabled={busy}
              style={primaryButtonStyle(busy)}
            >
              {busy ? 'Enabling USDC…' : 'Enable USDC (0.5 XLM reserve)'}
            </button>
          </section>
        )}

        {/* Featured USDT0 enable card. Mainnet only — USDT0's issuer does not
            exist on testnet, where changeTrust would fail with op_no_issuer. */}
        {!hasUsdt0 && !loading && network.name === 'mainnet' && (
          <section className="card" style={{ marginBottom: '2rem', padding: '1.25rem', borderColor: 'rgba(38,161,123,0.3)', background: 'rgba(38,161,123,0.05)' }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
              <RegisteredAssetMark code="USDT0" meta={issuerMeta[`USDT0:${USDT0_MAINNET_ISSUER}`]} />
              <div style={{ minWidth: 0 }}>
                <h2 style={{ ...sectionHeadingStyle, color: '#26A17B' }}>Featured asset: USDT0 (Tether USD)</h2>
                <p style={{ color: 'var(--muted)', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
                  Tether&apos;s USD stablecoin bridged to Stellar. Adding a USDT0 trustline requires locking <strong>0.5 XLM</strong> of refundable reserve upfront.
                </p>
                {usdt0Disclosure && (
                  <p style={disclosureAlertStyle}>
                    {usdt0Disclosure}
                  </p>
                )}
                {issuerMeta[`USDT0:${USDT0_MAINNET_ISSUER}`]?.description ? (
                  <p style={{ ...clampedNoteStyle, marginBottom: '0.75rem' }}>
                    {issuerMeta[`USDT0:${USDT0_MAINNET_ISSUER}`].description}
                  </p>
                ) : null}
              </div>
            </div>
            <button
              onClick={() => setPendingAsset({ code: 'USDT0', issuer: USDT0_MAINNET_ISSUER })}
              disabled={busy}
              style={primaryButtonStyle(busy)}
            >
              {busy ? 'Enabling USDT0…' : 'Enable USDT0 (0.5 XLM reserve)'}
            </button>
          </section>
        )}

        {/* Confirmation Modal / Breakdown before enabling any asset */}
        {pendingAsset && pendingImpact && (
          <div className="card" style={{ marginBottom: '1.5rem', border: '1px solid var(--accent)', background: 'rgba(212,175,55,0.08)', padding: '1.25rem' }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--accent)', marginBottom: '0.5rem' }}>
              Confirm Enabling {pendingAsset.code}
            </h3>
            <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', marginBottom: '0.75rem' }}>
              {TRUSTLINE_RESERVE_EXPLANATION} You can remove it any time its balance is zero and it has no open offers.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', background: 'rgba(0,0,0,0.25)', padding: '0.75rem', borderRadius: '0.5rem', marginBottom: '0.75rem', fontSize: '0.8125rem' }}>
              <div>
                <p style={{ color: 'var(--muted)' }}>Reserve cost:</p>
                <p style={{ fontWeight: 600, color: '#e5484d' }}>-{TRUSTLINE_RESERVE_COST_XLM} XLM (locked)</p>
              </div>
              <div>
                <p style={{ color: 'var(--muted)' }}>Spendable now:</p>
                <p style={{ fontWeight: 600, color: 'var(--fg)' }}>{pendingImpact.currentSpendable} XLM</p>
              </div>
              <div style={{ gridColumn: '1 / -1', borderTop: '1px solid var(--line)', paddingTop: '0.5rem' }}>
                <p style={{ color: 'var(--muted)' }}>Spendable balance after enabling:</p>
                <p style={{ fontWeight: 600, color: pendingImpact.canAfford ? 'var(--up)' : '#e5484d' }}>
                  {pendingImpact.projectedSpendable} XLM {!pendingImpact.canAfford ? '(Insufficient balance)' : ''}
                </p>
              </div>
            </div>

            {!pendingImpact.canAfford && (
              <p style={{ color: '#e5484d', fontSize: '0.8125rem', marginBottom: '0.75rem' }}>
                You do not have enough spendable XLM to fund the {TRUSTLINE_RESERVE_COST_XLM} XLM reserve plus the network fee. Top up your wallet with XLM first.
              </p>
            )}

            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button
                onClick={() => void submitChangeTrust(pendingAsset.code, pendingAsset.issuer, false)}
                disabled={busy || !pendingImpact.canAfford}
                style={primaryButtonStyle(busy || !pendingImpact.canAfford)}
              >
                {busy ? 'Enabling…' : `Confirm & Enable (locks ${TRUSTLINE_RESERVE_COST_XLM} XLM)`}
              </button>
              <button
                onClick={() => setPendingAsset(null)}
                disabled={busy}
                style={removeButtonStyle(busy)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Featured USDY enable card. Mainnet only — USDY's issuer does not
            exist on testnet, where changeTrust would fail with op_no_issuer. */}
        {!hasUsdy && !loading && network.name === 'mainnet' && (
          <section className="card" style={{ marginBottom: '2rem', padding: '1.25rem', borderColor: 'rgba(212,175,55,0.3)', background: 'rgba(212,175,55,0.05)' }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
              <RegisteredAssetMark code="USDY" meta={issuerMeta[`USDY:${USDY_MAINNET_ISSUER}`]} />
              <div style={{ minWidth: 0 }}>
                <h2 style={{ ...sectionHeadingStyle, color: 'var(--accent)' }}>Featured asset: USDY (Ondo US Dollar Yield)</h2>
                <p style={{ color: 'var(--muted)', fontSize: '0.85rem', marginBottom: '0.5rem' }}>
                  Ondo&apos;s US Treasuries-backed, yield-bearing token.
                </p>
                <div style={{ fontSize: '0.8125rem', color: 'var(--muted)', marginBottom: '0.75rem', lineHeight: 1.5 }}>
                  <p>• Reserve cost: <strong>{TRUSTLINE_RESERVE_COST_XLM} XLM</strong> (locked, returned when removed)</p>
                  <p>• Spendable now: <strong>{spendableXlm} XLM</strong> &rarr; After enabling: <strong>{usdyImpact.projectedSpendable} XLM</strong></p>
                </div>
                {issuerMeta[`USDY:${USDY_MAINNET_ISSUER}`]?.description ? (
                  <p style={{ ...clampedNoteStyle, marginBottom: '0.75rem' }}>
                    {issuerMeta[`USDY:${USDY_MAINNET_ISSUER}`].description}
                  </p>
                ) : null}
              </div>
            </div>
            <button
              onClick={() => setPendingAsset({ code: 'USDY', issuer: USDY_MAINNET_ISSUER })}
              disabled={busy || !usdyImpact.canAfford}
              style={primaryButtonStyle(busy || !usdyImpact.canAfford)}
            >
              {busy ? 'Enabling USDY…' : !usdyImpact.canAfford ? `Insufficient XLM (needs ${TRUSTLINE_RESERVE_COST_XLM} XLM reserve plus fee)` : `Enable USDY (${TRUSTLINE_RESERVE_COST_XLM} XLM reserve)`}
            </button>
          </section>
        )}

        {/* Existing trustlines */}
        <section style={{ marginBottom: '2rem' }}>
          <h2 style={sectionHeadingStyle}>Your trustlines</h2>
          {unread && loading ? (
            <div className="card">
              <PendingRows count={2} className="vw-assetline" icon={36} />
            </div>
          ) : trustlines.length === 0 ? (
            <p style={mutedTextStyle}>{unread ? 'Your trustlines could not be read.' : 'No trustlines yet. Add one below.'}</p>
          ) : (
            trustlines.map((line, i) => {
              const price = prices[`${line.code}:${line.issuer}`]
              const usdVal = price != null ? Number(line.balance) * price : null
              const rowDisclosure = issuerDisclosures[line.issuer]
              const meta = issuerMeta[`${line.code}:${line.issuer}`]
              const registered = isRegisteredIssuer(line.code, line.issuer) && getRegisteredAsset(line.code)?.code === line.code
                ? getRegisteredAsset(line.code)
                : null
              const canRemove = canRemoveTrustline(line)
              const refusalReason = getRemovalRefusalReason(line)

              return (
                <div key={`${line.code}-${line.issuer}`} className="card" style={trustlineRowStyle}>
                  <div style={{ display: 'flex', gap: '0.75rem', minWidth: 0, alignItems: 'center' }}>
                    {registered ? <RegisteredAssetMark code={line.code} meta={meta} /> : null}
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontWeight: 600, color: 'var(--fg)' }}>
                        {line.code}
                        {meta && meta.name !== line.code ? (
                          <span style={{ fontWeight: 400, color: 'var(--muted)' }}> · {meta.name}</span>
                        ) : null}
                      </p>
                      {registered ? (
                        <p style={mutedTextStyle}>Issuer: {registered.issuerName}</p>
                      ) : (
                        <span style={{ fontSize: '0.75rem', color: 'rgba(229,72,77,0.9)', background: 'rgba(229,72,77,0.1)', padding: '2px 6px', borderRadius: 4, display: 'inline-block', marginTop: 2, marginBottom: 2 }}>
                          Unverified asset
                        </span>
                      )}
                      {meta?.description ? (
                        <p style={clampedNoteStyle}>{meta.description}</p>
                      ) : null}
                      <p style={{ ...mutedTextStyle, fontFamily: 'monospace', fontSize: '0.7rem', wordBreak: 'break-all' }}>
                        {line.issuer}
                      </p>
                      <p style={mutedTextStyle}>
                        Balance: {line.balance} {usdVal != null ? `(~$${usdVal.toFixed(2)} USD)` : ''}
                      </p>
                      <p style={{ ...mutedTextStyle, color: 'var(--accent)', marginTop: '0.25rem' }}>
                        Locked reserve: {comesBack[i]} XLM (returns to spendable balance upon removal)
                      </p>
                      {refusalReason && (
                        <p style={{ fontSize: '0.75rem', color: '#e5484d', marginTop: '0.25rem' }}>
                          {refusalReason}
                        </p>
                      )}
                      {rowDisclosure && (
                        <p style={{ ...mutedTextStyle, fontSize: '0.75rem', marginTop: '0.25rem', color: 'var(--muted)' }}>
                          {rowDisclosure}
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => void submitChangeTrust(line.code, line.issuer, true)}
                    disabled={busy || !canRemove}
                    title={canRemove ? `Remove trustline and reclaim ${comesBack[i]} XLM reserve` : refusalReason || 'Balance must be zero to remove'}
                    style={removeButtonStyle(busy || !canRemove)}
                  >
                    {canRemove ? `Remove (reclaim ${comesBack[i]} XLM)` : 'Remove'}
                  </button>
                </div>
              )
            })
          )}
        </section>

        {/* Add by anchor domain */}
        <section style={{ marginBottom: '2rem' }}>
          <h2 style={sectionHeadingStyle}>Add from an anchor</h2>
          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <input
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="anchor domain, e.g. centre.io"
              style={inputStyle}
              aria-label="Anchor domain"
            />
            <button onClick={() => void handleSearch()} disabled={searching || !domain.trim()} style={primaryButtonStyle(searching || !domain.trim())}>
              {searching ? 'Searching…' : 'Search'}
            </button>
          </div>
          {anchorAssets.map((asset) => {
            const already = hasTrustline(balances, asset.code, asset.issuer)
            const disc = anchorDisclosures[asset.issuer] || issuerDisclosures[asset.issuer]
            return (
              <div key={`${asset.code}-${asset.issuer}`} className="card" style={trustlineRowStyle}>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontWeight: 600, color: 'var(--fg)' }}>{asset.code}</p>
                  <p style={{ ...mutedTextStyle, fontFamily: 'monospace', fontSize: '0.7rem', wordBreak: 'break-all' }}>
                    {asset.issuer}
                  </p>
                  <p style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '2px' }}>
                    Reserve cost: 0.5 XLM (locked, not spent — released if removed)
                  </p>
                  {disc && (
                    <p style={disclosureAlertStyle}>
                      {disc}
                    </p>
                  )}
                </div>
                <button
                  onClick={() => setPendingAsset({ code: asset.code, issuer: asset.issuer })}
                  disabled={busy || already}
                  style={primaryButtonStyle(busy || already)}
                >
                  {already ? 'Added' : 'Add trustline'}
                </button>
              </div>
            )
          })}
        </section>

        {/* Add manually */}
        <section>
          <h2 style={sectionHeadingStyle}>Add by issuer</h2>
          <p style={{ ...mutedTextStyle, fontSize: '0.8rem', marginBottom: '0.75rem' }}>
            {TRUSTLINE_RESERVE_EXPLANATION}
          </p>
          <input
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            placeholder="Asset code, e.g. USDC"
            style={{ ...inputStyle, marginBottom: '0.5rem' }}
            aria-label="Asset code"
          />
          <input
            value={manualIssuer}
            onChange={(e) => setManualIssuer(e.target.value)}
            placeholder="Issuer address (G…)"
            style={{ ...inputStyle, marginBottom: '0.75rem' }}
            aria-label="Issuer address"
          />
          {manualDisclosure && (
            <p style={disclosureAlertStyle}>
              {manualDisclosure}
            </p>
          )}
          <button onClick={handleManualAdd} disabled={busy} style={primaryButtonStyle(busy)}>
            Add trustline (0.5 XLM reserve)
          </button>
        </section>

      </main>
    </div>
  )
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function RegisteredAssetMark({ code, meta }: { code: string; meta?: IssuerTomlMetadata }) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  if (meta?.imageUrl && meta.imageUrl !== brokenUrl) {
    return (
      <img
        src={meta.imageUrl}
        alt=""
        width={36}
        height={36}
        onError={() => setBrokenUrl(meta.imageUrl)}
        style={{ width: 36, height: 36, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }}
      />
    )
  }
  return (
    <span aria-hidden="true" style={letterMarkStyle}>
      {letterAvatar(code)}
    </span>
  )
}

const backButtonStyle: CSSProperties = {
  background: 'none',
  border: 'none',
  cursor: 'pointer',
  color: 'var(--fg)',
  display: 'flex',
  alignItems: 'center',
  gap: '0.375rem',
  fontSize: '0.875rem',
}

const navTitleStyle: CSSProperties = {
  fontSize: '0.875rem',
  fontWeight: 600,
  color: 'var(--fg)',
}

const headingStyle: CSSProperties = {
  fontFamily: 'Lora, Georgia, serif',
  fontWeight: 600,
  fontSize: '1.9rem',
  lineHeight: 1.1,
  marginBottom: '0.5rem',
}

const sectionHeadingStyle: CSSProperties = {
  fontSize: '0.95rem',
  fontWeight: 600,
  color: 'var(--fg)',
  marginBottom: '0.75rem',
}

const mutedTextStyle: CSSProperties = {
  color: 'var(--muted)',
  fontSize: '0.8125rem',
}

const clampedNoteStyle: CSSProperties = {
  ...mutedTextStyle,
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
}

const letterMarkStyle: CSSProperties = {
  width: 36,
  height: 36,
  borderRadius: 8,
  flexShrink: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'var(--field)',
  color: 'var(--fg)',
  fontWeight: 700,
  fontSize: '0.95rem',
}

const trustlineRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '1rem',
  marginBottom: '0.5rem',
}

const inputStyle: CSSProperties = {
  flex: 1,
  width: '100%',
  background: 'var(--near-black)',
  border: '1px solid var(--line)',
  borderRadius: '0.5rem',
  padding: '0.625rem 0.75rem',
  color: 'var(--fg)',
  fontSize: '0.875rem',
}

function primaryButtonStyle(disabled: boolean): CSSProperties {
  return {
    background: disabled ? 'var(--field)' : 'var(--gold)',
    color: disabled ? 'var(--muted)' : 'var(--near-black)',
    border: 'none',
    borderRadius: '0.5rem',
    padding: '0.625rem 1rem',
    fontWeight: 600,
    fontSize: '0.875rem',
    cursor: disabled ? 'not-allowed' : 'pointer',
    // Wraps rather than running past the card when the label is long, as
    // "Insufficient XLM (needs 0.5 XLM reserve plus fee)" does on a phone.
    maxWidth: '100%',
    textAlign: 'center',
  }
}

function removeButtonStyle(disabled: boolean): CSSProperties {
  return {
    background: 'none',
    border: '1px solid var(--line)',
    borderRadius: '0.5rem',
    padding: '0.5rem 0.875rem',
    color: disabled ? 'var(--muted)' : '#e5484d',
    fontSize: '0.8125rem',
    cursor: disabled ? 'not-allowed' : 'pointer',
    whiteSpace: 'nowrap',
  }
}

const disclosureAlertStyle: CSSProperties = {
  fontSize: '0.8125rem',
  color: 'var(--muted)',
  background: 'rgba(253,218,36,0.06)',
  borderLeft: '3px solid var(--accent)',
  padding: '0.5rem 0.75rem',
  borderRadius: '0 0.25rem 0.25rem 0',
  marginBottom: '0.75rem',
  lineHeight: 1.4,
}

