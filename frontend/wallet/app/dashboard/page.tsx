'use client'
import { isNonSafariIOS } from '@/lib/iosBrowser'
import { walletSession } from '@/lib/walletStorage'
import { buildSignAuthEntry, getFeePayerKeypair } from '@/lib/passkeySigner'

export const dynamic = 'force-dynamic'

import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ConnectDAppModal } from '@/components/ConnectDAppModal'
import { DefiTiles } from '@/components/DefiTiles'
import { WalletConnectApprovalModal } from '@/components/WalletConnectApprovalModal'
import { DepositModal } from '@/components/DepositModal'
import { TxDetailSheet, type TxRecord } from '@/components/TxDetailSheet'
import { PrivateBalanceCard } from '@/components/PrivateBalanceCard'
import { StealthSweepCard } from '@/components/StealthSweepCard'
import { isPrivacyEnabled, isStealthEnabled } from '@/lib/privacy/config'
import { useHome } from '@/hooks/useHome'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { usePrivacyRecoveryNotice } from '@/hooks/usePrivacyRecoveryNotice'
import { useSessionWallet } from '@/hooks/useSessionWallet'
import { ensureFeePayer, isFeePayerPrfDowngrade, getFeePayerDiagnostics, peekFeePayerAddress } from '@/lib/feePayer'
import { change24h, historyKey, isComparableTotal, readHistory, recordSnapshot, writeHistory } from '@/lib/balanceHistory'
import { assetKey, assetsOf, isRead } from '@/lib/homePortfolio'
import { forgetMoved, updateHome } from '@/lib/homeSnapshot'
import { buildFriendbotUrl, getNetwork, getNetworkName, walletConfig } from '@/lib/network'
import { isMultisigAvailable } from '@/lib/multisigConfig'
import { sweepContractBalance } from '@/lib/sweepContractBalance'
import { useInvisibleWallet } from '@veil/sdk'
import { ensureWalletDeployed } from '@/lib/walletDeployment'
import { Eye, EyeOff } from 'lucide-react'
import { formatTxAmount } from '@/lib/formatTxAmount'
import { Amount, Pending, PendingRows, Row } from '@/components/ui/primitives'
import { formatFiat, hydrateCurrency, useCurrency } from '@/lib/currency'
import { PortfolioSummary } from '@/components/PortfolioSummary'
import { movableWalletAssets, type IssuedWalletAsset } from '@/lib/moveFromWallet'
import { moveAssetToSpending } from '@/lib/moveToSpending'
import { timeLabel } from '@/lib/timeLabel'

const network = getNetwork()

/** Numbers older than this say "Updating…" while new ones are read. */
const OLD_MS = 60_000
/** The 24h change compares numbers read just now, never remembered ones. */
const FRESH_MS = 5 * 60_000

function DashboardPageContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  useInactivityLock()
  const wallet = useInvisibleWallet(walletConfig)

  const walletAddress = useSessionWallet()
  // The G… spending account. Undefined until it is known, null when there is none.
  const [spending, setSpending] = useState<string | null>()
  const { home, portfolio, pending, waiting, failed, refresh } = useHome(walletAddress, spending)
  const [selectedTx, setSelectedTx]       = useState<TxRecord | null>(null)
  const [isFunding, setIsFunding]         = useState(false)
  const [fundingError, setFundingError]   = useState<string | null>(null)
  const [copied, setCopied]               = useState(false)
  const [isSweeping, setIsSweeping]         = useState(false)
  const [sweepError, setSweepError]         = useState<string | null>(null)
  const [sweepDismissed, setSweepDismissed] = useState(false)
  const [movingAsset, setMovingAsset]       = useState<string | null>(null)
  const [moveError, setMoveError]           = useState<string | null>(null)
  const [moveDismissed, setMoveDismissed]   = useState(false)
  const [showConnectDapp, setShowConnectDapp] = useState(false)
  const [connectToast, setConnectToast] = useState<string | null>(null)
  const [sep24Modal, setSep24Modal] = useState<'deposit' | 'withdraw' | null>(null)
  // PRF downgrade: surfaced as a dismissible banner (issue #629).
  const [prfDowngradeDismissed, setPrfDowngradeDismissed] = useState(false)
  const [showPrfDowngrade, setShowPrfDowngrade]           = useState(false)
  // Only used to pick a sentence in the banner below — never to decide whether
  // to attempt PRF, which is always attempted and judged on its real outcome.
  const [suggestSafari, setSuggestSafari]                 = useState(false)
  // #711: true when this wallet's privacy keys cannot be re-derived from a
  // passkey elsewhere — the private-balance card warns before anything shields.
  const privacyRecoveryUnsupported = usePrivacyRecoveryNotice()

  // Shoulder-surfing guard. Persisted, but read after mount so the server and
  // client render the same first paint.
  const [hideAmounts, setHideAmounts] = useState(false)
  const hideLoaded = useRef(false)
  // Before the first paint, so a hidden balance never shows for a frame.
  useLayoutEffect(() => {
    try { setHideAmounts(localStorage.getItem('veil_hide_amounts') === '1') } catch { /* blocked storage */ }
    hideLoaded.current = true
  }, [])
  useEffect(() => {
    if (!hideLoaded.current) return
    try { localStorage.setItem('veil_hide_amounts', hideAmounts ? '1' : '0') } catch { /* blocked storage */ }
  }, [hideAmounts])

  // Balances are priced in USD upstream; this renders them in whichever
  // currency the user picked (naira by default for the launch market).
  const { code: currencyCode, rate: fxRate } = useCurrency()
  useEffect(() => { hydrateCurrency() }, [])
  const usd = (n: number) => formatFiat(n, currencyCode, fxRate)

  // Null means "could not be priced". Holding nothing is worth 0, not unknown.
  // It takes both accounts to say that: one read and one not leaves it unknown.
  const allRead = home.contractXlm !== null && home.spendingXlm !== null
  const holdsNo = (kind: 'cash' | 'lending' | 'invest') => allRead && !portfolio.lines.some((line) => line.kind === kind)
  const holdsNothing = allRead && portfolio.lines.length === 0 && portfolio.lpPositions.length === 0
  const money = (value: number | null, isPending: boolean) =>
    hideAmounts ? '••••' : isPending ? <Pending /> : value === null ? '—' : usd(value)

  // XLM and issued assets (USDC…) in the wallet contract, which the web Send,
  // Swap and Pay screens cannot spend until they are moved.
  const contractXlm = home.contractXlm ?? 0
  const walletHeld = useMemo(() => movableWalletAssets(home.contractAssets ?? []), [home.contractAssets])

  // 24h change on the total. Recorded locally rather than fetched: Lens serves
  // a spot price and nothing historical, so this is the change in what the
  // wallet is worth. Null — and so hidden — until a snapshot is a day old.
  const [dayChange, setDayChange] = useState<number | null>(null)
  const settled = !waiting.has('balances') && !waiting.has('quotes')
  useEffect(() => {
    const now = Date.now()
    if (!walletAddress || !settled || now - home.balancesAt > FRESH_MS) return
    const held = assetsOf(home)
    const priced = held.flatMap((asset) => {
      const quote = home.quotes[assetKey(asset)]
      return quote && quote.price !== null && now - quote.at < FRESH_MS ? [parseFloat(asset.balance) * quote.price] : []
    })
    // A partial total is not comparable with a full one, and recording it would
    // report a price-feed outage as a loss. Drop the chip entirely until every
    // asset is priced rather than showing a number nobody can act on.
    if (!isComparableTotal(held.length, priced.length)) {
      setDayChange(null)
      return
    }
    const total = priced.reduce((sum, value) => sum + value, 0)
    const key = historyKey(getNetworkName(), walletAddress)
    const history = recordSnapshot(readHistory(key), total, now)
    writeHistory(key, history)
    setDayChange(change24h(history, total, now))
  }, [walletAddress, settled, home])

  const transactions = home.activity
  const recent = (transactions ?? []).slice(0, 4)

  const [multisigAvailable, setMultisigAvailable] = useState(false)

  useEffect(() => {
    if (!walletSession.getItem('invisible_wallet_address')) { router.replace('/lock'); return }

    // The chip is the main way into /multisig, and that route is gated on
    // networks where the contract is not installed (#672) — so offering the
    // chip there would just bounce the user straight back here. Resolved after
    // mount because the active network lives in localStorage.
    setMultisigAvailable(isMultisigAvailable())

    // An address this device already knows can be read at once. Establish the
    // fee-payer for this session meanwhile (idempotent, no passkey prompt).
    // PRF wallets keep the seed in sessionStorage only — never copied to
    // localStorage — so the lock protects it at rest (ADR 0003, C3).
    setSpending(peekFeePayerAddress() ?? undefined)
    void ensureFeePayer(undefined, { passive: true }).catch(() => null).then(() => {
      setSpending(peekFeePayerAddress())
      // After the fee-payer is established, check whether a silent PRF→legacy
      // downgrade occurred (issue #629). Show a banner if so.
      setShowPrfDowngrade(isFeePayerPrfDowngrade(getFeePayerDiagnostics()))
      setSuggestSafari(isNonSafariIOS())
    })
  }, [router])

  useEffect(() => {
    if (!connectToast) return
    const timer = setTimeout(() => setConnectToast(null), 2500)
    return () => clearTimeout(timer)
  }, [connectToast])

  // ── Service worker registration + background polling ─────────────────────
  useEffect(() => {
    if (!walletAddress || typeof window === 'undefined' || !('serviceWorker' in navigator)) return
    navigator.serviceWorker.register('/sw.js').then(reg => {
      const sw = reg.active ?? reg.installing ?? reg.waiting
      sw?.postMessage({ type: 'VEIL_REGISTER_ACCOUNT', account: walletAddress, cursor: 'now' })
    }).catch(() => { /* SW registration failed — non-fatal */ })
  }, [walletAddress])

  // ── Notification permission — ask once, when there is a payment to show ───
  const historyCame = !waiting.has('activity') && recent.length > 0
  useEffect(() => {
    if (!historyCame) return
    if (typeof Notification === 'undefined') return
    if (Notification.permission !== 'default') return
    if (localStorage.getItem('veil_notif_asked')) return
    localStorage.setItem('veil_notif_asked', '1')
    Notification.requestPermission().catch(() => { /* denied — graceful degradation */ })
  }, [historyCame])

  // ── Deep-link: ?tx=<hash> from notification tap ───────────────────────────
  useEffect(() => {
    const hash = searchParams?.get('tx')
    const tx = hash && transactions?.find(t => t.hash === hash)
    if (tx) setSelectedTx(tx)
  }, [searchParams, transactions])

  const handleFund = async () => {
    setIsFunding(true)
    setFundingError(null)
    try {
      // Friendbot only funds classic G... accounts, not C... contract addresses.
      // ensureFeePayer re-establishes the fee-payer (PRF-derived when supported,
      // legacy fallback otherwise) without persisting the seed to localStorage.
      const feePayer = await ensureFeePayer()
      if (!feePayer) throw new Error('No passkey found. Please register again.')
      const signerPublicKey = feePayer.publicKey()

      if (getNetwork().name !== 'testnet') {
        setSpending(signerPublicKey)
        await refresh()
        setFundingError(
          `Fee-payer restored. Fund ${signerPublicKey} with XLM from an external wallet to send or swap on mainnet.`
        )
        return
      }

      const friendbotUrl = buildFriendbotUrl(signerPublicKey)
      if (!friendbotUrl) {
        setSpending(signerPublicKey)
        await refresh()
        setFundingError('Friendbot is unavailable.')
        return
      }

      const res = await fetch(friendbotUrl)
      // 400 means the account is already funded — just refresh balances
      if (!res.ok && res.status !== 400) throw new Error('Friendbot failed')
      setSpending(signerPublicKey)
      if (res.ok) await new Promise(r => setTimeout(r, 2000))
      await refresh()
    } catch (err: unknown) {
      setFundingError(err instanceof Error ? err.message : 'Funding failed. Please try again.')
    } finally {
      setIsFunding(false)
    }
  }

  // ── Sweep C... SAC balance to fee-payer ─────────────────────────────────────
  // Mirrors the signAuthEntry logic from useInvisibleWallet but without React
  // state management so it can be used in a plain async handler.
  const handleSweep = async () => {
    setIsSweeping(true)
    setSweepError(null)
    try {
      const feePayerKp = getFeePayerKeypair()
      const localSignAuthEntry = buildSignAuthEntry()

      // Moving the contract's own balance is a call `__check_auth` answers, so
      // the contract must exist. Wallets are deployed on first use; funds can
      // sit at an undeployed address, and this is exactly that first use.
      await ensureWalletDeployed(wallet.deploy, walletAddress)

      await sweepContractBalance(
        walletAddress!,
        feePayerKp,
        localSignAuthEntry,
        network.rpcUrl,
        network.networkPassphrase,
      )
      setSweepDismissed(false)
      // It has left the contract whether or not the next read gets an answer.
      updateHome(walletAddress!, { contractXlm: 0 })
      await refresh()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setSweepError(
        msg.includes('NotAllowedError') || msg.includes('cancelled')
          ? 'Passkey verification was cancelled. Please try again.'
          : msg
      )
    } finally {
      setIsSweeping(false)
    }
  }

  // ── Move an issued asset (USDC…) from C... to the fee-payer ────────────────
  // Same passkey-authorised transfer as the XLM sweep, with one step XLM does
  // not need: a G account cannot receive an asset it has no trustline for.
  const handleMoveAsset = async (asset: IssuedWalletAsset) => {
    setMovingAsset(`${asset.code}:${asset.issuer}`)
    setMoveError(null)
    try {
      await moveAssetToSpending(asset, walletAddress!, wallet.deploy)
      setMoveDismissed(false)
      forgetMoved(walletAddress!, asset)
      await refresh()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setMoveError(
        msg.includes('NotAllowedError') || msg.includes('cancelled')
          ? 'Passkey verification was cancelled. Please try again.'
          : msg
      )
    } finally {
      setMovingAsset(null)
    }
  }

  return (
    <div className="wallet-shell">

      {/* Header */}
      <header className="wallet-nav">
        <span style={{
          fontFamily: 'Anton, Impact, sans-serif',
          fontSize: '1.25rem', letterSpacing: '0.08em',
          color: 'var(--gold)', userSelect: 'none',
        }}>
          VEIL
        </span>
        {walletAddress && (
          <button
            onClick={async () => {
              await navigator.clipboard.writeText(walletAddress)
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            }}
            className='settings-button'
            style={{ color: "var(--color-muted)"}}
            title="Copy wallet address"
          >
            <span className="address-chip">
              {walletAddress.slice(0, 6)}…{walletAddress.slice(-6)}
            </span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" style={{ color: copied ? 'var(--teal)' : 'rgba(246,247,248,0.35)', flexShrink: 0 }}>
              {copied
                ? <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                : <><rect x="9" y="9" width="13" height="13" rx="2" stroke="currentColor" strokeWidth="1.75"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" stroke="currentColor" strokeWidth="1.75"/></>
              }
            </svg>
          </button>
        )}
        <button
          aria-label='Settings'
          onClick={() => router.push('/settings')}
          className='settings-button'
          style={{ color: "var(--color-muted)"}}
          title="Settings"
        >
          
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.75"/>
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </button>
      </header>

      <main className="wallet-main wallet-main--wide" style={{ paddingTop: '3rem', paddingBottom: '3rem' }}>


        {/* ── Header row: the screen's name, then the three things people
            come here to do. Hiding balances is a setting of the view, so it
            is an icon beside the title rather than a fourth action. ── */}
        <div className="vw-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <h1 className="vw-title">Your wallet</h1>
            <button
              type="button"
              className="vw-iconbtn"
              onClick={() => setHideAmounts(v => !v)}
              aria-label={hideAmounts ? 'Show balances' : 'Hide balances'}
              title={hideAmounts ? 'Show balances' : 'Hide balances'}
            >
              {hideAmounts ? <EyeOff size={18} strokeWidth={1.75} /> : <Eye size={18} strokeWidth={1.75} />}
            </button>
          </div>
          <div className="vw-actions">
            <button className="vw-pill vw-pill--gold" onClick={() => setSep24Modal('deposit')}>Add money</button>
            <button className="vw-pill" onClick={() => router.push('/send')}>Send</button>
            <button className="vw-pill" onClick={() => router.push('/receive')}>Receive</button>
          </div>
        </div>

        {/* ── Fee-payer missing banner (after cache clear) ── */}
        {spending === null && (
          <div className="vw-notice">
            <p style={{ fontSize: '0.875rem', color: 'var(--off-white)', marginBottom: '0.5rem', fontWeight: 500 }}>
              Signing key not found
            </p>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.55)', marginBottom: '0.875rem', lineHeight: 1.5 }}>
              Your browser storage was cleared. Tap below to set up a new fee-payer account so you can send, swap, and use the agent.
            </p>
            <button
              className="btn-secondary"
              onClick={handleFund}
              disabled={isFunding}
              style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', width: 'auto' }}
            >
              {isFunding
                ? <div className="spinner" style={{ width: '14px', height: '14px' }} />
                : 'Set up fee-payer'}
            </button>
            {fundingError && (
              <p style={{ color: 'var(--teal)', fontSize: '0.75rem', marginTop: '0.625rem' }}>{fundingError}</p>
            )}
          </div>
        )}

        {/* ── PRF downgrade warning banner (issue #629) ── */}
        {showPrfDowngrade && !prfDowngradeDismissed && (
          <div className="vw-notice vw-notice--warn">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--off-white)', fontWeight: 500, marginBottom: '0.375rem' }}>
                Gas account: this browser can&apos;t derive the preferred one
              </p>
              <button
                id="dashboard-prf-downgrade-dismiss"
                onClick={() => setPrfDowngradeDismissed(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', fontSize: '1rem', lineHeight: 1, padding: '0 0 0 0.5rem' }}
                title="Dismiss"
              >
                ×
              </button>
            </div>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.55)', marginBottom: '0.875rem', lineHeight: 1.5 }}>
              Your wallet address is unaffected — it comes from the passkey itself, not from this. What changed is the account that pays network fees: this browser gave no WebAuthn PRF result, so an older derivation was used. Every device still derives that one too and prefers whichever account actually holds a balance, so once this one is funded it stays yours.{suggestSafari ? ' On iPhone and iPad only Safari offers PRF — open this page in Safari before funding anything if you would rather have the preferred derivation.' : ' Safari on iOS 18.4 or later supports PRF, if you would rather have the preferred derivation.'}
            </p>
            <button
              id="dashboard-prf-downgrade-details"
              className="btn-gold"
              onClick={() => router.push('/settings/fee-payer')}
              style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', color: 'var(--color-muted)' }}
            >
              View diagnostics
            </button>
          </div>
        )}

        {/* ── Sweep prompt: contract SAC balance detected ── */}
        {contractXlm > 0 && !sweepDismissed && (
          <div className="vw-notice">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--off-white)', fontWeight: 500, marginBottom: '0.375rem' }}>
                Funds in contract wallet
              </p>
              <button
                onClick={() => setSweepDismissed(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', fontSize: '1rem', lineHeight: 1, padding: '0 0 0 0.5rem' }}
                title="Dismiss"
              >
                ×
              </button>
            </div>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.55)', marginBottom: '0.875rem', lineHeight: 1.5 }}>
              {contractXlm.toFixed(7)} XLM arrived at your contract address (C…) and can&apos;t be spent directly. Move it to your spending wallet to use it.
            </p>
            {sweepError && (
              <p style={{ color: 'var(--teal)', fontSize: '0.75rem', marginBottom: '0.625rem' }}>{sweepError}</p>
            )}
            <button
              className="btn-secondary"
              onClick={handleSweep}
              disabled={isSweeping}
              style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', width: 'auto' }}
            >
              {isSweeping
                ? <div className="spinner" style={{ width: '14px', height: '14px' }} />
                : 'Move to spending wallet'}
            </button>
          </div>
        )}


        {/* ── Move prompt: USDC (or another issued asset) held by the contract ── */}
        {walletHeld.length > 0 && !moveDismissed && (
          <div className="vw-notice">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--off-white)', fontWeight: 500, marginBottom: '0.375rem' }}>
                Money in your wallet address
              </p>
              <button
                onClick={() => setMoveDismissed(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', fontSize: '1rem', lineHeight: 1, padding: '0 0 0 0.5rem' }}
                title="Dismiss"
              >
                ×
              </button>
            </div>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.55)', marginBottom: '0.875rem', lineHeight: 1.5 }}>
              Send, Swap and Pay use your spending wallet. Move this there to use it. You will be asked for your passkey.
            </p>
            {moveError && (
              <p style={{ color: 'var(--teal)', fontSize: '0.75rem', marginBottom: '0.625rem' }}>{moveError}</p>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              {walletHeld.map((asset) => {
                const key = `${asset.code}:${asset.issuer}`
                return (
                  <button
                    key={key}
                    className="btn-secondary"
                    onClick={() => handleMoveAsset(asset)}
                    disabled={movingAsset !== null}
                    style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', width: 'auto' }}
                  >
                    {movingAsset === key
                      ? <div className="spinner" style={{ width: '14px', height: '14px' }} />
                      : `Move ${asset.balance} ${asset.code} to spending wallet`}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* ── Three-column layout: center + right rail ──
            The row container. `.vw-center-col` and `.vw-rail` were written as
            flex children and left as plain siblings, so they stacked and the
            rail rendered full width under the activity feed instead of beside
            it. The CSS for the layout was there the whole time; nothing put the
            two columns in a row. */}
        {/* ── Balance plate and earning: full width, above the columns ──
            One total, one source: the plate and the portfolio card both read
            the memoized buildPortfolio result (#740), so the headline number
            and the bucket split can never disagree with each other. It opens
            with the numbers from last time and renews them where they stand. */}
          <div className="vw-balance-row">
            <div className="vw-silver" aria-busy={pending.total}>
              <div className="vw-silver__sheen" />
              <div className="vw-silver__labelrow">
                <div className="vw-silver__label">Total balance</div>
                <div className="vw-silver__status" role="status">
                  {waiting.has('balances') ? (
                    isRead(home)
                      ? Date.now() - home.balancesAt > OLD_MS && 'Updating…'
                      : <span className="sr-only">Loading your balance</span>
                  ) : failed && (
                    <>
                      {home.balancesAt > 0
                        ? `Not updated since ${timeLabel(home.balancesAt)}`
                        : isRead(home) ? 'Some of it could not be read' : 'Could not be read'}
                      <button type="button" onClick={() => void refresh()}>Try again</button>
                    </>
                  )}
                </div>
              </div>
              <div className="vw-silver__amountrow">
                <div className="vw-silver__amount" data-testid="home-total">
                  {money(portfolio.totalUsd ?? (holdsNothing ? 0 : null), pending.total)}
                </div>
                {!hideAmounts && dayChange !== null && (
                  <span className={'vw-silver__delta ' + (dayChange >= 0 ? 'vw-silver__delta--up' : 'vw-silver__delta--down')}>
                    {dayChange >= 0 ? '▲' : '▼'} {Math.abs(dayChange).toFixed(2)}% · 24h
                  </span>
                )}
              </div>
              <div style={{ position: 'relative', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '24px', gap: '12px', flexWrap: 'wrap' }}>
                {([
                  ['Cash', portfolio.cashUsd ?? (holdsNo('cash') ? 0 : null), pending.total],
                  ['Lending', portfolio.lendingUsd ?? (home.lending?.length === 0 ? 0 : null), pending.lending],
                  ['Invest', portfolio.investUsd ?? (holdsNo('invest') ? 0 : null), pending.total],
                ] as const).map(([label, bucketUsd, isPending]) => (
                  <div key={label} style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '10px', letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(15,15,15,0.6)', fontWeight: 700 }}>{label}</div>
                    <div style={{ fontSize: '15px', fontWeight: 700, color: '#0F0F0F', whiteSpace: 'nowrap' }}>
                      {money(bucketUsd, isPending)}
                    </div>
                  </div>
                ))}
              </div>
              {home.reserve && !hideAmounts && (
                <div style={{ position: 'relative', marginTop: '10px', fontSize: '11px', color: '#0F0F0F', opacity: 0.8, lineHeight: 1.4 }}>
                  <strong>{home.reserve.totalReserve.toFixed(1)} XLM</strong> is set aside as the network&apos;s reserve for this account, so it can&apos;t be spent.
                </div>
              )}
            </div>

            <div className="vw-panel" style={{ flex: 1, minWidth: 0, padding: '26px 28px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px' }}>
                <div className="vw-label">Earning</div>
                <div className="vw-sub">Blend USDC pool</div>
              </div>
              <p style={{ fontSize: '14px', color: 'rgba(246,247,248,0.6)', lineHeight: 1.7, marginTop: '12px' }}>
                Idle USDC can earn interest in the Blend pool. Nothing is deposited
                unless you approve it with your passkey.
              </p>
              <div style={{ flex: 1 }} />
              <button className="vw-pill" style={{ alignSelf: 'flex-start', marginTop: '18px' }} onClick={() => router.push('/earn')}>
                Open earn
              </button>
            </div>
          </div>

        {/* ── DeFi, in DeFi mode only (lib/walletMode.ts). Always rendered
            and shown by CSS from the attribute on <html>, so it is there from
            first paint instead of popping in after hydration. ── */}
        <div className="veil-defi-only">
          <div className="vw-panel vw-defi">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px' }}>
              <div className="vw-label">DeFi</div>
              <button type="button" className="vw-link" onClick={() => router.push('/defi')}>See all</button>
            </div>
            <DefiTiles />
          </div>
        </div>

        {/* ── Shielded pool balance. Flag-gated inside the card (V131); the
            scan stub below stands in for the V134 client until it lands. */}
        <PrivateBalanceCard
          balances={[]}
          syncState="syncing"
          hideAmounts={hideAmounts}
          recoveryWarning={privacyRecoveryUnsupported}
        />

        {/* ── Stealth receipts: delayed sweeps into this wallet. Testnet-only
            preview, gated on the privacy flag and the stealth flag. */}
        {isPrivacyEnabled() && isStealthEnabled() && <StealthSweepCard />}

        {/* ── Two columns below the balance: assets wide on the left,
            activity and the agent narrow on the right, as the design has it.
            `.vw-center-col` and `.vw-rail` were written as flex children and
            left as plain siblings, so they stacked and the rail rendered full
            width under the feed. The layout CSS was there the whole time;
            nothing put the two columns in a row. */}
        <div className="vw-dash-row">
        <div className="vw-center-col">
          {/* ── Activity feed ── */}
          <div className="vw-panel" style={{ padding: '8px 26px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', padding: '20px 0 4px' }}>
              <div className="vw-label">Activity</div>
              <button className="vw-link" onClick={() => router.push('/activity')}>See all</button>
            </div>
            {pending.activity ? (
              <PendingRows count={4} className="vw-listrow" />
            ) : recent.length === 0 ? (
              <p style={{ fontSize: '13px', color: 'rgba(246,247,248,0.4)', padding: '14px 0' }}>
                {transactions ? 'Nothing yet.' : 'Your activity could not be read. It is tried again when you come back to this page.'}
              </p>
            ) : recent.map((tx) => (
              <Row key={tx.id} className="vw-listrow" onClick={() => setSelectedTx(tx)}>
                <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                  <span style={{ fontSize: '14px', fontWeight: 500 }}>
                    {tx.type === 'sent' ? 'Sent' : tx.type === 'swapped' ? 'Swapped' : 'Received'}
                  </span>
                  <span className="vw-meta">
                    {tx.counterparty.length > 12
                      ? tx.counterparty.slice(0, 6) + '…' + tx.counterparty.slice(-6)
                      : tx.counterparty}
                  </span>
                </span>
                <Amount className={`text-sm font-semibold shrink-0 ${tx.type === 'received' ? 'text-teal' : 'text-off-white'}`}>
                  {hideAmounts
                    ? '••••'
                    : (tx.type === 'sent' ? '-' : tx.type === 'received' ? '+' : '') + formatTxAmount(tx.amount) + ' ' + tx.asset}
                </Amount>
              </Row>
            ))}
          </div>

          {/* ── Agent card (center bottom) ── */}
          <div className="vw-agent">
            <div className="vw-label">Agent</div>
            <p style={{ fontSize: '14px', color: 'rgba(246,247,248,0.6)', lineHeight: 1.7 }}>
              Type what you want done, for example &ldquo;swap 10 XLM to USDC and send it to
              Ada&rdquo;. It prepares the transactions and you approve each one with your passkey.
            </p>
            <button className="vw-pill" style={{ alignSelf: 'flex-start', marginTop: '6px' }} onClick={() => router.push('/agent')}>
              Open agent
            </button>
          </div>
        </div>

        {/* ── Assets: the home screen's one list of holdings, wide on the
            left. It is the same buildPortfolio result the plate reads (#740),
            so the two never disagree. A second, plainer "Assets" list used to
            sit here under a full-width "Portfolio" card, which showed every
            token twice on one screen; this card replaced both. */}
        <div className="vw-rail">
          <PortfolioSummary
            portfolio={portfolio}
            currencyCode={currencyCode}
            fxRate={fxRate}
            hideAmounts={hideAmounts}
            walletAddress={walletAddress}
            loading={pending.assets}
            unread={!allRead}
            pricing={pending.total}
            onManage={() => router.push('/assets')}
            onOpenLine={(line) => router.push(
              line.issuer && line.status !== 'unresolved'
                ? '/token/' + line.code + '?issuer=' + line.issuer
                : '/token/' + line.code,
            )}
          />
        </div>
        </div>

        {/* ── The routes the sidebar does not carry ───────────────────────
            Below the balance, not above it. The design opens on the money;
            these are somewhere to go afterwards, and they are the only way to
            reach Assets, Vault, Pools, NFTs and dApp connections at all. */}
        <div className="vw-more vw-more--scroll">
          <button className="vw-chip" onClick={() => router.push('/assets')}>Assets</button>
          <button className="vw-chip" onClick={() => setSep24Modal('withdraw')}>Withdraw</button>
          <button className="vw-chip" onClick={() => router.push('/vault')}>Vault</button>
          <button className="vw-chip" onClick={() => router.push('/pools')}>Pools</button>
          <button className="vw-chip" onClick={() => router.push('/nfts')}>NFTs</button>
          {multisigAvailable ? (
            <button className="vw-chip" onClick={() => router.push('/multisig')}>Multisig</button>
          ) : null}
          <button className="vw-chip" onClick={() => setShowConnectDapp(true)}>Connect dApp</button>
        </div>

      </main>

      {selectedTx && (
        <TxDetailSheet tx={selectedTx} onClose={() => setSelectedTx(null)} />
      )}

      <ConnectDAppModal
        isOpen={showConnectDapp}
        onClose={() => setShowConnectDapp(false)}
        onConnected={(name) => {
          setShowConnectDapp(false)
          setConnectToast(`Connected to ${name}`)
        }}
      />

      {connectToast && (
        <div
          style={{
            position: 'fixed',
            left: '50%',
            bottom: '1.25rem',
            transform: 'translateX(-50%)',
            zIndex: 70,
            background: 'rgba(32, 34, 38, 0.95)',
            border: '1px solid var(--border-dim)',
            borderRadius: '999px',
            padding: '0.625rem 0.95rem',
            color: 'var(--off-white)',
            fontSize: '0.8125rem',
          }}
        >
          {connectToast}
        </div>
      )}

      <WalletConnectApprovalModal />

      {sep24Modal && walletAddress && (
        <DepositModal
          mode={sep24Modal}
          walletAddress={walletAddress}
          onClose={() => setSep24Modal(null)}
        />
      )}
    </div>
  )
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<div className="wallet-shell"><main className="wallet-main" /></div>}>
      <DashboardPageContent />
    </Suspense>
  )
}
