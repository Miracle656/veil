'use client'
import { isNonSafariIOS } from '@/lib/iosBrowser'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { buildSignAuthEntry, getFeePayerKeypair } from '@/lib/passkeySigner'

export const dynamic = 'force-dynamic'

import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { ConnectDAppModal } from '@/components/ConnectDAppModal'
import { DefiTiles } from '@/components/DefiTiles'
import { EmptyTestWallet } from '@/components/defi/EmptyTestWallet'
import { OnNetwork, useWalletNetwork } from '@/components/defi/OnNetwork'
import { WalletConnectApprovalModal } from '@/components/WalletConnectApprovalModal'
import { DepositModal } from '@/components/DepositModal'
import { TxDetailSheet, type TxRecord } from '@/components/TxDetailSheet'
import { PrivateBalanceCard } from '@/components/PrivateBalanceCard'
import { StealthSweepCard } from '@/components/StealthSweepCard'
import { getDefaultAnchor } from '@/lib/anchors'
import { isPrivacyEnabled, isStealthEnabled } from '@/lib/privacy/config'
import { useHome } from '@/hooks/useHome'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { usePrivacyRecoveryNotice } from '@/hooks/usePrivacyRecoveryNotice'
import { useSessionWallet } from '@/hooks/useSessionWallet'
import { useTestMoney } from '@/hooks/useTestMoney'
import { useWalletSetup } from '@/hooks/useWalletSetup'
import { KEY_ONLY_HERE, PHRASE_KEY_ID, ensureFeePayer, hasNoPasskeyHere, isFeePayerPrfDowngrade, getFeePayerDiagnostics, getFeePayerMode, keyOnlyHereText, peekFeePayerAddress, peekFeePayerSecret, spendingKeyOnlyHere } from '@/lib/feePayer'
import { change24h, historyKey, isComparableTotal, readHistory, recordSnapshot, writeHistory } from '@/lib/balanceHistory'
import { assetKey, assetsOf, isRead } from '@/lib/homePortfolio'
import { forgetMoved, updateHome } from '@/lib/homeSnapshot'
import { errorInWords } from '@/lib/horizonError'
import { seenByHorizon } from '@/lib/horizonSeen'
import { buildFriendbotUrl, getNetwork, getNetworkName, walletConfig } from '@/lib/network'
import { isMultisigAvailable } from '@/lib/multisigConfig'
import { sweepContractBalance } from '@/lib/sweepContractBalance'
import { useInvisibleWallet } from '@veil/sdk'
import { ANOTHER_PASSKEY_MESSAGE, ensureWalletDeployed, otherSettingsMessage } from '@/lib/walletDeployment'
import { ArrowUpRight, Eye, EyeOff, X } from 'lucide-react'
import { formatTxAmount } from '@/lib/formatTxAmount'
import { Amount, Pending, PendingRows, Row } from '@/components/ui/primitives'
import { formatFiat, hydrateCurrency, useCurrency } from '@/lib/currency'
import { PortfolioSummary } from '@/components/PortfolioSummary'
import { movableWalletAssets, type IssuedWalletAsset } from '@/lib/moveFromWallet'
import { listed } from '@/lib/perpsMarkets'
import { howItIsApproved, needsWordsAgain } from '@/lib/phraseSigner'
import { MOVE_NOT_ANSWERED, loadSpendingAccount, moveAssetToSpending } from '@/lib/moveToSpending'
import { bringOver, moneyAtOldAddresses, type OldMoney } from '@/lib/oldMoney'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { timeLabel } from '@/lib/timeLabel'
import { yieldIsOpen } from '@/lib/yield/open'

const network = getNetwork()

/** Kept for the session once the notice about this account's key was put away. */
const keyNoticeSeen = (account: string | null | undefined) => `veil_key_notice_seen_${account}`

/** Numbers older than this say "Updating…" while new ones are read. */
const OLD_MS = 60_000
/** The 24h change compares numbers read just now, never remembered ones. */
const FRESH_MS = 5 * 60_000

/** Something that waits for a tap before the rest of Home is any use: what it is, why, and the button, if there is one. */
function Prompt({ title, children, error, onDismiss, action }: {
  title: string
  children: ReactNode
  error?: string | null
  onDismiss?: () => void
  action?: ReactNode
}) {
  return (
    <section className="vw-prompt on-sand">
      <div className="vw-prompt__text">
        <h2 className="veil-h3">{title}</h2>
        <p className="veil-small">{children}</p>
        {error && <p role="alert" className="veil-error">{error}</p>}
      </div>
      {action && <div className="vw-prompt__go">{action}</div>}
      {onDismiss && (
        <button type="button" className="vw-prompt__close" onClick={onDismiss} aria-label="Dismiss" title="Dismiss">
          <X size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
    </section>
  )
}

function DashboardPageContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  useInactivityLock()
  const wallet = useInvisibleWallet(walletConfig)

  const walletAddress = useSessionWallet()
  // The G… spending account. Undefined until it is known, null when there is none.
  const [spending, setSpending] = useState<string | null>()
  /** Its key is not open here, though the address may be known. */
  const [noKey, setNoKey] = useState(false)
  const { home, portfolio, pending, waiting, failed, refresh } = useHome(walletAddress, spending)
  const [selectedTx, setSelectedTx]       = useState<TxRecord | null>(null)
  const [isFunding, setIsFunding]         = useState(false)
  const [fundingError, setFundingError]   = useState<string | null>(null)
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
  // Asked of the key itself, so it is said in every session and not only in the
  // one that made the key. Put away, it stays away until the next session.
  const keyOnlyHere = !!spending && spendingKeyOnlyHere() ? keyOnlyHereText() : null
  const dismissKeyNotice = () => {
    setPrfDowngradeDismissed(true)
    walletSession.setItem(keyNoticeSeen(spending), '1')
  }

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

  // Test money is worth nothing, whatever the price of the real asset: on
  // testnet the card says how much XLM there is, and nothing says dollars.
  const testnet = useWalletNetwork() === 'testnet'
  const testMoney = useTestMoney(testnet ? spending : null, () => void refresh())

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

  // Only a wallet set up for this website can be asked to move it from here.
  const inWallet = [
    ...walletHeld.map((asset) => `${formatTxAmount(asset.balance)} ${asset.code}`),
    ...(contractXlm > 0 ? [`${formatTxAmount(contractXlm.toFixed(7))} XLM`] : []),
  ]
  const setup = useWalletSetup(inWallet.length > 0 ? walletAddress : null)
  const elsewhere = setup === 'android-app' || setup === 'another-passkey' || setup === 'other-settings' ? setup : null
  // A wallet that came back with its 12 words signs with them, and this tab forgets them when it locks.
  const [wordsGone, setWordsGone] = useState(false)
  useEffect(() => setWordsGone(needsWordsAgain()), [])
  const [wordsPutOff, setWordsPutOff] = useState(false)
  // While nobody knows, nothing is offered: it could be a wallet of the Veil app. It is read again by itself.
  const canMove = (setup === 'this-website' || setup === 'not-set-up') && !wordsGone
  // Put away until the amounts change: there is nothing to do about it here, so it is said once.
  const [putAway, setPutAway] = useState<string | null>(null)
  const elsewhereKey = `veil_money_elsewhere_${walletAddress}`
  useEffect(() => { setPutAway(walletLocal.getItem(elsewhereKey)) }, [elsewhereKey])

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
    // Before the notice about its key can show, so one put away does not flash.
    const noticeSeen = () => setPrfDowngradeDismissed(walletSession.getItem(keyNoticeSeen(peekFeePayerAddress())) !== null)
    noticeSeen()
    setSpending(peekFeePayerAddress() ?? undefined)
    void ensureFeePayer(undefined, { passive: true }).catch(() => null).then(() => {
      noticeSeen()
      setSpending(peekFeePayerAddress())
      setNoKey(!peekFeePayerSecret())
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
      if (!feePayer) {
        throw new Error(
          walletLocal.getItem('invisible_wallet_key_id') === PHRASE_KEY_ID
            ? 'This wallet has no spending key here. Recover it again with your 12-word phrase to bring the key back.'
            : !walletLocal.getItem('invisible_wallet_key_id')
              ? 'No passkey found. Please register again.'
              : getFeePayerMode()?.startsWith('prf')
                ? 'Your passkey did not give the key of your spending account. Tap again and approve it. If that does not help, open Veil in the browser where you made this wallet.'
                : 'The key of your spending account is not in this browser. Recover your wallet to look for it again.',
        )
      }
      setNoKey(false)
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
      // It is new, and may be empty, in a wallet that came back with its 12 words.
      if (hasNoPasskeyHere()) await loadSpendingAccount()

      // Moving the contract's own balance is a call `__check_auth` answers, so
      // the contract must exist. Wallets are deployed on first use; funds can
      // sit at an undeployed address, and this is exactly that first use.
      await ensureWalletDeployed(wallet.deploy, walletAddress)

      const hash = await sweepContractBalance(
        walletAddress!,
        feePayerKp,
        localSignAuthEntry,
        network.rpcUrl,
        network.networkPassphrase,
      )
      await seenByHorizon(hash)
      setSweepDismissed(false)
      // It has left the contract whether or not the next read gets an answer.
      updateHome(walletAddress!, { contractXlm: 0 })
      await refresh()
    } catch (err: unknown) {
      const msg = errorInWords(err, MOVE_NOT_ANSWERED)
      setSweepError(
        msg.includes('NotAllowedError') || msg.includes('cancelled')
          ? 'Passkey verification was cancelled. Please try again.'
          : msg
      )
    } finally {
      setIsSweeping(false)
    }
  }

  // ── Money at a spending address of before (lib/oldKeys.ts) ──────────────────
  const [oldMoney, setOldMoney] = useState<OldMoney[]>([])
  const [bringing, setBringing] = useState<{ address: string; error?: string } | null>(null)
  useEffect(() => {
    if (!spending) return
    let here = true
    void moneyAtOldAddresses(spending).then((found) => { if (here) setOldMoney(found) })
    return () => { here = false }
  }, [spending])
  const handleBringOver = async (one: OldMoney) => {
    setBringing({ address: one.address })
    try {
      await seenByHorizon(await bringOver(one, spending!))
      setBringing(null)
      setOldMoney((all) => all.filter(({ address }) => address !== one.address))
      await refresh()
    } catch (err: unknown) {
      if (isPasskeyCancellation(err)) return setBringing(null)
      setBringing({ address: one.address, error: errorInWords(err) })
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
    <div className="wallet-shell" data-tour-hold={isFunding || isSweeping || movingAsset !== null || undefined}>

      <div className="wallet-main">
        {/* The card below says it to the eye. */}
        <h1 className="sr-only">Your wallet</h1>

        {/* ── Things to settle first ── */}
        <EmptyTestWallet money={testMoney} />
        {(spending === null || noKey) && (
          <Prompt
            title="Your spending account is not open yet"
            error={fundingError}
            action={
              <button className="veil-btn veil-btn--sm" onClick={handleFund} disabled={isFunding}>
                {isFunding ? <><span className="spinner" aria-hidden="true" /> Setting up…</> : 'Set up fee-payer'}
              </button>
            }
          >
            Veil could not open it in this browser. Set it up to send, swap and use the agent.
          </Prompt>
        )}

        {/* A key only this browser has, or a PRF downgrade (issue #629) */}
        {(showPrfDowngrade || keyOnlyHere) && !prfDowngradeDismissed && (
          <Prompt
            title={keyOnlyHere === KEY_ONLY_HERE ? 'Your spending key is only in this browser' : keyOnlyHere ? 'Your spending key may be only in this tab' : 'Gas account: this browser can’t derive the preferred one'}
            onDismiss={dismissKeyNotice}
            action={
              <button className="veil-btn veil-btn--sm veil-btn--line" onClick={() => router.push('/settings/fee-payer')}>
                {keyOnlyHere ? 'See your spending account' : 'View diagnostics'}
              </button>
            }
          >
            {keyOnlyHere ? (
              <>
                {keyOnlyHere}
                {keyOnlyHere === KEY_ONLY_HERE && suggestSafari && ' On iPhone and iPad, Safari can make a key from your passkey instead, for another spending account. Open this page there before you put money in.'}
              </>
            ) : (
              <>
                Your wallet address is unaffected: it comes from the passkey itself, not from this. What changed is the account that pays network fees. This browser gave no WebAuthn PRF result, so an older derivation was used. Every device still derives that one too and prefers whichever account holds a balance, so once this one is funded it stays yours.{suggestSafari ? ' On iPhone and iPad only Safari offers PRF: open this page in Safari before funding anything if you would rather have the preferred derivation.' : ' Safari on iOS 18.4 or later supports PRF, if you would rather have the preferred derivation.'}
              </>
            )}
          </Prompt>
        )}

        {/* Money that came to a spending address this browser used before */}
        {spending && oldMoney.map((one) => (
          <Prompt
            key={one.address}
            title="Money at an earlier address of yours"
            error={bringing?.address === one.address ? bringing.error : null}
            action={
              <button className="veil-btn veil-btn--sm" onClick={() => handleBringOver(one)} disabled={!!bringing && !bringing.error}>
                {bringing?.address === one.address && !bringing.error ? <><span className="spinner" aria-hidden="true" /> Moving…</> : 'Bring it to your spending account'}
              </button>
            }
          >
            {formatTxAmount(one.xlm)} XLM arrived at <span className="veil-mono break-all">{one.address}</span>, which was your spending address before. Bring it over to use it, and do not give that address to anybody any more.
          </Prompt>
        ))}

        {/* XLM at the contract address, which nothing here can spend until it is moved */}
        {contractXlm > 0 && canMove && !sweepDismissed && (
          <Prompt
            title="Funds in contract wallet"
            error={sweepError}
            onDismiss={() => setSweepDismissed(true)}
            action={
              <button className="veil-btn veil-btn--sm" onClick={handleSweep} disabled={isSweeping}>
                {isSweeping ? <><span className="spinner" aria-hidden="true" /> Moving…</> : 'Move to spending wallet'}
              </button>
            }
          >
            {formatTxAmount(contractXlm.toFixed(7))} XLM arrived at your contract address (C…) and can&apos;t be spent directly. Move it to your spending wallet to use it.
          </Prompt>
        )}

        {/* The same for USDC and other issued assets */}
        {walletHeld.length > 0 && canMove && !moveDismissed && (
          <Prompt
            title="Money in your wallet address"
            error={moveError}
            onDismiss={() => setMoveDismissed(true)}
            action={walletHeld.map((asset) => {
              const key = `${asset.code}:${asset.issuer}`
              return (
                <button key={key} className="veil-btn veil-btn--sm" onClick={() => handleMoveAsset(asset)} disabled={movingAsset !== null}>
                  {movingAsset === key
                    ? <><span className="spinner" aria-hidden="true" /> Moving…</>
                    : `Move ${formatTxAmount(asset.balance)} ${asset.code} to spending wallet`}
                </button>
              )
            })}
          >
            Send, Swap and Pay use your spending wallet. Move this there to use it. {howItIsApproved()}
          </Prompt>
        )}

        {/* Nothing here can sign for the wallet until its words are typed again. */}
        {wordsGone && !elsewhere && !wordsPutOff && (
          <Prompt
            title={inWallet.length > 0 ? 'Money that needs your 12 words' : 'Your 12 words are needed again'}
            onDismiss={inWallet.length > 0 ? undefined : () => setWordsPutOff(true)}
            action={
              <button className="veil-btn veil-btn--sm" onClick={() => router.push('/recover')}>
                Type my 12 words
              </button>
            }
          >
            {inWallet.length > 0 && <>{listed(inWallet)} {inWallet.length > 1 ? 'are' : 'is'} in your wallet&apos;s own address (C…). </>}
            This wallet has no passkey here, so your 12 words approve what leaves {inWallet.length > 0 ? 'that address' : <>its own address (C…)</>}. Veil forgets them when it
            locks and when the tab is closed.
          </Prompt>
        )}

        {/* The same money when this website cannot sign for the wallet: where it can be used, and no button that would only fail. */}
        {inWallet.length > 0 && elsewhere && putAway !== inWallet.join() && (
          <Prompt
            title={elsewhere === 'android-app' ? 'Money to use from your phone' : 'Money in your wallet address'}
            onDismiss={() => { walletLocal.setItem(elsewhereKey, inWallet.join()); setPutAway(inWallet.join()) }}
          >
            {listed(inWallet)} {inWallet.length > 1 ? 'are' : 'is'} in this wallet&apos;s own address.{' '}
            {elsewhere === 'android-app'
              ? 'The Veil app on Android set this wallet up on Stellar, so only the app can move money out of it. Open it on your phone and tap Send. Your balance here counts this too.'
              : elsewhere === 'another-passkey'
                ? ANOTHER_PASSKEY_MESSAGE
                : otherSettingsMessage(walletAddress!)}
          </Prompt>
        )}

        {/* ── The balance ──
            One total, one source: the card and the list of assets both read the
            memoized buildPortfolio result (#740), so the two can never disagree.
            It opens with the numbers from last time and renews them where they
            stand. */}
        <section className="vw-silver on-steel" aria-busy={pending.total} aria-label="Balance">
          <div className="vw-silver__sheen" />
          <div className="vw-silver__top">
            <div>
              <div className="vw-silver__label">{testnet ? 'Test money, no value' : 'Total balance'}</div>
              <div className="vw-silver__status" role="status">
                {waiting.has('balances') ? (
                  isRead(home)
                    ? Date.now() - home.balancesAt > OLD_MS && 'Updating…'
                    : <span className="sr-only">Loading your balance</span>
                ) : failed && (
                  <>
                    {!navigator.onLine && 'You’re offline. '}
                    {home.balancesAt > 0
                      ? `Not updated since ${timeLabel(home.balancesAt)}`
                      : isRead(home) ? 'Some of it could not be read' : 'Could not be read'}
                    <button type="button" onClick={() => void refresh()}>Try again</button>
                  </>
                )}
              </div>
            </div>
            <button
              type="button"
              className="veil-iconbtn"
              onClick={() => setHideAmounts(v => !v)}
              aria-label={hideAmounts ? 'Show balances' : 'Hide balances'}
              title={hideAmounts ? 'Show balances' : 'Hide balances'}
            >
              {hideAmounts ? <EyeOff size={19} strokeWidth={1.75} /> : <Eye size={19} strokeWidth={1.75} />}
            </button>
          </div>

          <div className="vw-silver__amountrow">
            <div className="veil-figure" data-testid="home-total">
              {testnet
                ? hideAmounts ? '••••' : pending.assets ? <Pending /> : allRead ? `${formatTxAmount((contractXlm + home.spendingXlm!).toFixed(2))} XLM` : '—'
                : money(portfolio.totalUsd ?? (holdsNothing ? 0 : null), pending.total)}
            </div>
            {!testnet && !hideAmounts && dayChange !== null && (
              <span className={'vw-silver__delta ' + (dayChange >= 0 ? 'vw-silver__delta--up' : 'vw-silver__delta--down')}>
                {dayChange >= 0 ? 'Up' : 'Down'} {Math.abs(dayChange).toFixed(2)}% in 24 hours
              </span>
            )}
          </div>

          <div className="vw-silver__foot">
            {!testnet && <dl className="vw-silver__buckets">
              {([
                ['Cash', portfolio.cashUsd ?? (holdsNo('cash') ? 0 : null), pending.total],
                ['Lending', portfolio.lendingUsd ?? (home.lending?.length === 0 ? 0 : null), pending.lending],
                ['Invest', portfolio.investUsd ?? (holdsNo('invest') ? 0 : null), pending.total],
              ] as const).map(([label, bucketUsd, isPending]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{money(bucketUsd, isPending)}</dd>
                </div>
              ))}
            </dl>}
            <div className="vw-silver__go">
              <button className="veil-btn" onClick={() => router.push('/send')}>Send</button>
              <button className="veil-btn veil-btn--line" onClick={() => router.push('/receive')}>Receive</button>
              {/* On testnet Friendbot gives the money, and mostly nobody sells any. */}
              {(!testnet || getDefaultAnchor()) && (
                <button className="veil-btn veil-btn--line" onClick={() => setSep24Modal('deposit')}>Add money</button>
              )}
            </div>
          </div>

          {home.reserve && !hideAmounts && (
            <p className="vw-silver__reserve">
              {home.reserve.totalReserve.toFixed(1)} XLM is set aside as the network&apos;s reserve for this account, so it can&apos;t be spent.
            </p>
          )}
        </section>

        {/* ── DeFi, in DeFi mode only (lib/walletMode.ts). Always rendered and
            shown by CSS from the attribute on <html>, so it is there from first
            paint instead of popping in after hydration. ── */}
        <div className="veil-defi-only">
          <DefiTiles />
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

        {/* ── What you hold, and what happened ── */}
        <div className="vw-dash-row">
          <section className="vw-center-col" aria-labelledby="home-activity">
            <div className="vw-dash-head">
              <h2 id="home-activity" className="veil-h2">Activity</h2>
              <Link className="vw-link" href="/activity">See all</Link>
            </div>
            {pending.activity ? (
              <PendingRows count={4} className="vw-listrow" />
            ) : recent.length === 0 ? (
              <p className="veil-text py-4">
                {transactions ? 'Nothing yet.' : 'Your activity could not be read. It is tried again when you come back to this page.'}
              </p>
            ) : recent.map((tx) => (
              <Row key={tx.id} onClick={() => setSelectedTx(tx)}>
                <span className="grid gap-0.5 min-w-0">
                  <span className="font-semibold [overflow-wrap:anywhere]">
                    {tx.deposit ?? (tx.type === 'sent' ? 'Sent' : tx.type === 'swapped' ? 'Swapped' : 'Received')}
                  </span>
                  <span className="vw-meta">
                    {tx.deposit && 'From '}
                    {tx.toSelf
                      ? 'yourself'
                      : tx.counterparty.length > 12
                      ? tx.counterparty.slice(0, 6) + '…' + tx.counterparty.slice(-6)
                      : tx.counterparty}
                  </span>
                </span>
                <Amount className={`font-semibold shrink-0 ${tx.type === 'received' && !tx.toSelf ? 'text-up' : ''}`}>
                  {hideAmounts
                    ? '••••'
                    : (tx.type === 'sent' ? '-' : tx.type === 'received' && !tx.toSelf ? '+' : '') + formatTxAmount(tx.amount) + ' ' + tx.asset}
                </Amount>
              </Row>
            ))}
          </section>

          {/* The home screen's one list of holdings: the same buildPortfolio
              result the card reads (#740). */}
          <div className="vw-rail">
            <PortfolioSummary
              portfolio={portfolio}
              currencyCode={currencyCode}
              fxRate={fxRate}
              hideAmounts={hideAmounts}
              walletAddress={walletAddress}
              testMoney={testnet}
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

        {/* ── Where to go next ── */}
        <div className="veil-fit">
          <div className="veil-panels vw-home-next">
            <section className="veil-panel on-teal">
              <h2 className="veil-h2">Earn on dollars you are not spending</h2>
              <p className="veil-text">
                <OnNetwork
                  testnet="Idle USDC can earn interest in a Blend pool. Nothing is deposited unless you approve it with your passkey."
                  mainnet={
                    yieldIsOpen()
                      ? 'Lend 1 to 100 USDC at a time through a Blend pool and earn interest. The pool is another team’s contracts, and your USDC can be lost. Nothing is deposited unless you approve it with your passkey.'
                      : 'New deposits are closed for now. If you have lent USDC, it is in Earn, and you can take it out.'
                  }
                />
              </p>
              <Link href="/earn" className="veil-link mt-auto">Open Earn <ArrowUpRight size={18} aria-hidden="true" /></Link>
            </section>
            <section className="veil-panel on-lilac">
              <h2 className="veil-h2">Type what you want done</h2>
              <p className="veil-text">
                Try &ldquo;swap 10 XLM to USDC and send it to Ada&rdquo;. The agent prepares the transactions and you approve each one with your passkey.
              </p>
              <Link href="/agent" className="veil-link mt-auto">Open the agent <ArrowUpRight size={18} aria-hidden="true" /></Link>
            </section>
          </div>
        </div>

        {/* The routes the menu does not carry: the only way to reach Assets,
            Vault, Pools, NFTs and dApp connections. */}
        <nav className="vw-more" aria-label="More of your wallet">
          <Link className="vw-link" href="/assets">Assets</Link>
          <button type="button" className="vw-link" onClick={() => setSep24Modal('withdraw')}>Withdraw</button>
          <Link className="vw-link" href="/vault">Vault</Link>
          <Link className="vw-link" href="/pools">Pools</Link>
          <Link className="vw-link" href="/nfts">NFTs</Link>
          {multisigAvailable ? <Link className="vw-link" href="/multisig">Multisig</Link> : null}
          <button type="button" className="vw-link" onClick={() => setShowConnectDapp(true)}>Connect dApp</button>
        </nav>
      </div>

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

      {connectToast && <div role="status" className="veil-toast">{connectToast}</div>}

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
    <Suspense fallback={<div className="wallet-shell"><div className="wallet-main" /></div>}>
      <DashboardPageContent />
    </Suspense>
  )
}
