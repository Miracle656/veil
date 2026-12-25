'use client'

/**
 * Cash out — USDC on Stellar to a Nigerian bank account, via Linq.
 *
 * The web counterpart of `frontend/mobile/app/cash-out.tsx`, built to the
 * `Veil Web.dc.html` design: a three-segment progress rail over amount, bank
 * account, and confirm, then a deposit panel with the ten-minute clock running.
 *
 * Ordered so the cheapest failure comes first. The amount is checked against
 * the balance before a bank is chosen, and the bank account is verified against
 * the bank's own records before any order exists. A wrong account number is
 * cheap to fix at step two and irreversible once naira has been sent.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'
import { Search, X } from 'lucide-react'

import { PageHeader, Pending } from '@/components/ui/primitives'
import { BankMark } from '@/components/BankMark'
import { HeldInWallet } from '@/components/HeldInWallet'
import { TxLink } from '@/components/ui/Job'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { useDepositsPaid } from '@/hooks/useDepositsPaid'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { NIGERIAN_BANKS, bankName } from '@/lib/nigerianBanks'
import { POPULAR_BANKS, bankMark, highlight } from '@/lib/bankMarks'
import { getNetwork, getNetworkName, getUsdcIssuer } from '@/lib/network'
import { isNairaNetwork } from '@/lib/ngn'
import { readContractAssetBalances } from '@/lib/contractAssets'
import { movableWalletAssets, type IssuedWalletAsset } from '@/lib/moveFromWallet'
import { moveAssetToSpending } from '@/lib/moveToSpending'
import { horizonErrorMessage } from '@/lib/horizonError'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import {
  OfframpUnavailable,
  activeOrder,
  createOrder,
  forgetActiveOrder,
  getOfframpRate,
  getOrderStatus,
  isFailure,
  isOfframpAvailable,
  isTerminal,
  lastKnownAvailability,
  rememberActiveOrder,
  rememberDepositAddress,
  verifyBankAccount,
  type OfframpCoin,
  type OfframpOrder,
  type VerifiedBank,
} from '@/lib/offramp'

type Step = 'amount' | 'bank' | 'review' | 'deposit' | 'done'

/** Linq expires an unpaid order ten minutes after it is created. */
const DEPOSIT_WINDOW_MS = 10 * 60 * 1000

/**
 * The asset this screen cashes out.
 *
 * Named because every quote on screen is naira per one unit of it: `ngn / rate`
 * is only the right number of asset if `rate` was asked for this asset, which the
 * backend now requires rather than guesses. A second asset here turns this into
 * per-selection state — it must not stay a constant while two assets are offered.
 */
const CASH_OUT_COIN: OfframpCoin = 'usdc'

const QUICK_AMOUNTS = [20_000, 50_000, 100_000, 250_000]

/**
 * Linq's status strings in the user's terms.
 *
 * The raw values are operational vocabulary. "awaiting_deposit" tells someone
 * nothing about whether their money is safe.
 */
function statusLabel(raw: string): string {
  const s = raw.toLowerCase()
  if (s.includes('await') || s.includes('initiated')) return 'Waiting for your USDC'
  if (s.includes('confirm')) return 'USDC received, confirming on Stellar'
  if (s.includes('bank queue')) return 'Deposit received, sending to the bank'
  if (s.includes('disbursed') || s.includes('completed') || s.includes('settled')) return 'Naira sent to the bank account'
  if (s.includes('expire') || s.includes('timeout')) return 'The deposit window closed'
  if (s.includes('refund')) return isFailure(s) ? 'Refunded to your wallet' : 'A refund is on its way to your wallet'
  if (s.includes('cancel') || s.includes('revers')) return isFailure(s) ? 'The order was cancelled' : 'The order is being cancelled'
  if (s.includes('failed') || s.includes('reject')) return 'The bank payout failed'
  return raw
}

/** A USDC figure as people read it: two decimals, grouped thousands. */
function formatUsdc(n: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function errorMessage(err: unknown): string {
  if (err instanceof OfframpUnavailable) {
    return `${err.message} Cash out is not available right now.`
  }
  return err instanceof Error ? err.message : 'Something went wrong.'
}

/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(
  CashOutPage,
  <div className="wallet-shell">
    <main className="wallet-main wallet-main--wide">
      <PageHeader title="Cash out to bank" />
    </main>
  </div>,
)

function CashOutPage() {
  const router = useRouter()

  const mainnetOnly = !isNairaNetwork()

  const [step, setStep] = useState<Step>('amount')
  const [available, setAvailable] = useState<boolean>(lastKnownAvailability())
  const [probed, setProbed] = useState(false)
  const [rate, setRate] = useState<number | null>(null)
  const [rateError, setRateError] = useState<string | null>(null)

  const [amountNGN, setAmountNGN] = useState('')
  const [bankCode, setBankCode] = useState('')
  const [bankQuery, setBankQuery] = useState('')
  const [accountNumber, setAccountNumber] = useState('')
  const [verified, setVerified] = useState<VerifiedBank | null>(null)

  const [order, setOrder] = useState<OfframpOrder | null>(null)
  const [createdAt, setCreatedAt] = useState<number | null>(null)
  /**
   * Held, not regenerated per click. The backend refuses to generate this on
   * purpose — a new key on a retry is how one order becomes two and both get
   * paid for — so a retry of the SAME order has to carry the same key. Cleared
   * whenever the user goes back to change the amount or the bank, because that
   * is a different order.
   */
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const [status, setStatus] = useState('initiated')
  /** The payment for the order, once it is in a ledger. */
  const [payHash, setPayHash] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [contractAddress, setContractAddress] = useState<string | null>(null)
  const [feePayer, setFeePayer] = useState<string | null>(null)
  /** null means "not known", never "zero" — the two lead to different actions. */
  const [usdcBalance, setUsdcBalance] = useState<number | null>(null)
  // USDC held by the wallet contract. Money another app pays out lands there,
  // and cash-out sends from the spending account, so without this a person who
  // was just paid sees "Available 0.00" with the money one step away.
  const [walletUsdc, setWalletUsdc] = useState<IssuedWalletAsset | null>(null)
  const [isMoving, setIsMoving] = useState(false)
  const [moveError, setMoveError] = useState<string | null>(null)
  /** Bumped after a move so both balances are read again. */
  const [balancesNonce, setBalancesNonce] = useState(0)

  useEffect(() => {
    if (!contractAddress || mainnetOnly) return
    let active = true
    const issuer = getUsdcIssuer()
    readContractAssetBalances(contractAddress, [])
      .then((held) => {
        if (!active) return
        setWalletUsdc(
          movableWalletAssets(held).find((a) => a.code === 'USDC' && a.issuer === issuer) ?? null,
        )
      })
      .catch(() => { /* a failed read offers nothing; it never invents a balance */ })
    return () => { active = false }
  }, [contractAddress, balancesNonce, mainnetOnly])

  async function handleMoveFromWallet() {
    if (!walletUsdc || !contractAddress) return
    setIsMoving(true)
    setMoveError(null)
    try {
      await moveAssetToSpending(walletUsdc, contractAddress)
      setBalancesNonce((n) => n + 1)
    } catch (err: unknown) {
      // Closing the passkey prompt moved nothing; the offer simply stays.
      if (!isPasskeyCancellation(err)) {
        setMoveError(horizonErrorMessage(err) ?? passkeyErrorMessage(err))
      }
    } finally {
      setIsMoving(false)
    }
  }

  // The refund address must be the CLASSIC account. A Veil wallet is a
  // contract, which cannot hold a trustline, so a refund sent there could never
  // settle.
  useEffect(() => {
    const stored = walletSession.getItem('invisible_wallet_address')
    if (!stored) {
      router.replace('/lock')
      return
    }
    setContractAddress(stored)

    const secret =
      walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
    if (secret) {
      try {
        setFeePayer(Keypair.fromSecret(secret).publicKey())
        return
      } catch {
        /* malformed secret falls through to the stored public key */
      }
    }
    const pub = walletLocal.getItem('veil_signer_public_key')
    if (pub) setFeePayer(pub)
  }, [router])

  useEffect(() => {
    if (mainnetOnly) return
    let cancelled = false
    void isOfframpAvailable().then((ok) => {
      if (cancelled) return
      setAvailable(ok)
      setProbed(true)
      if (!ok) return
      getOfframpRate(CASH_OUT_COIN)
        .then((r) => !cancelled && setRate(r.rate))
        .catch((err) => !cancelled && setRateError(errorMessage(err)))
    })
    return () => {
      cancelled = true
    }
  }, [mainnetOnly])

  // The spendable USDC on the classic account, which is the one that can send
  // to Linq's deposit address. Left null when Horizon cannot be reached: an
  // unknown balance shown as 0.00 tells the user they have nothing, which is a
  // different and much worse claim than saying we could not check.
  useEffect(() => {
    if (!feePayer || mainnetOnly) return
    let cancelled = false
    const horizon = getNetwork().horizonUrl.replace(/\/+$/, '')
    fetch(`${horizon}/accounts/${encodeURIComponent(feePayer)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((acct: { balances?: Array<{ asset_code?: string; asset_issuer?: string; balance: string }> }) => {
        if (cancelled) return
        // The registered USDC only. Anyone can issue an asset called USDC, and
        // a look-alike is not something the payout service will take.
        const issuer = getUsdcIssuer()
        const usdc = acct.balances?.find((b) => b.asset_code === 'USDC' && b.asset_issuer === issuer)
        setUsdcBalance(usdc ? Number(usdc.balance) : 0)
      })
      .catch(() => !cancelled && setUsdcBalance(null))
    return () => {
      cancelled = true
    }
  }, [feePayer, balancesNonce, mainnetOnly])

  // An order that was left is opened again as it stands: it is paid on another page.
  useEffect(() => {
    if (!feePayer) return
    const kept = activeOrder(feePayer)
    if (!kept) return
    setOrder(kept.order)
    setStatus(kept.order.status)
    setCreatedAt(kept.createdAt)
    setPayHash(kept.payHash ?? null)
    setStep('deposit')
  }, [feePayer])

  // What Send paid to the order's own address. Nothing more is offered to pay while
  // that is in doubt, nor once it went through.
  const paidBefore = useDepositsPaid(order?.walletAddress ?? null, getNetworkName())
  const doubt = paidBefore.find(({ is }) => is === 'sent') ?? null
  const landed = paidBefore.find(({ is }) => is === 'landed')?.hash ?? null
  useEffect(() => {
    if (!landed || !order || !feePayer || !createdAt || payHash) return
    setPayHash(landed)
    rememberActiveOrder({ account: feePayer, order, createdAt, payHash: landed })
  }, [landed, order, feePayer, createdAt, payHash])

  const failed = isFailure(status)
  /** Paid by this wallet, or by another: then the status says that it came. */
  const paid = payHash !== null || /bank queue|confirm|disbursed|settled/i.test(status)
  const canPay = !paid && !doubt && !failed && !/refund|cancel|revers/i.test(status) && secondsLeft !== 0

  function startAnother() {
    forgetActiveOrder()
    setOrder(null)
    setStatus('initiated')
    setCreatedAt(null)
    setSecondsLeft(null)
    setPayHash(null)
    setVerified(null)
    setStep('amount')
  }

  const ngn = Number(amountNGN.replace(/[^0-9.]/g, ''))
  const estimatedUsdc = rate && ngn > 0 ? ngn / rate : null

  const filteredBanks = useMemo(
    () => NIGERIAN_BANKS.filter((b) => b.name.toLowerCase().includes(bankQuery.trim().toLowerCase())),
    [bankQuery],
  )

  /**
   * Verification is a lookup, not a decision: it needs a bank and ten digits
   * and nothing else, so it runs as soon as it has both. The ref stops a failed
   * lookup retrying itself forever on the same pair.
   */
  const attempted = useRef<string | null>(null)
  useEffect(() => {
    if (step !== 'bank') return
    const account = accountNumber.trim()
    if (!bankCode || account.length !== 10) return
    const key = `${bankCode}:${account}`
    if (attempted.current === key) return
    attempted.current = key

    let cancelled = false
    setError(null)
    setBusy(true)
    verifyBankAccount(bankCode, account)
      .then((v) => !cancelled && setVerified(v))
      .catch((err) => {
        if (cancelled) return
        setVerified(null)
        setError(errorMessage(err))
      })
      .finally(() => !cancelled && setBusy(false))
    return () => {
      cancelled = true
    }
  }, [step, bankCode, accountNumber])

  const clearVerification = useCallback(() => {
    setVerified(null)
    setError(null)
    attempted.current = null
  }, [])

  async function handleCreateOrder() {
    setError(null)
    setBusy(true)
    try {
      if (!verified) throw new Error('Verify the bank account first.')
      if (!feePayer) throw new Error('This browser has no classic account to refund to.')

      // Kept across retries of this same order, and only this one.
      const key = idempotencyKey ?? crypto.randomUUID()
      if (!idempotencyKey) setIdempotencyKey(key)

      const created = await createOrder({
        amountNGN: ngn,
        bankAccount: verified.accountNumber,
        bankCode: verified.bankCode,
        bankName: verified.bankName || bankName(verified.bankCode),
        accountName: verified.accountName,
        // The wallet placing the order. Required, and previously not sent at
        // all — which is why every web cash-out failed validation.
        walletAddress: feePayer,
        refundAddress: feePayer,
        idempotencyKey: key,
      })
      setOrder(created)
      setStatus(created.status)
      const at = Date.now()
      setCreatedAt(at)
      setPayHash(null)
      setIdempotencyKey(null)
      rememberActiveOrder({ account: feePayer, order: created, createdAt: at })
      // So activity can call this "Cashed out" instead of "Sent".
      rememberDepositAddress(created.walletAddress)
      setStep('deposit')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  // The deposit clock. Without a visible countdown the screen reads as "working
  // on it" when in fact it is waiting for the user, and the window closes
  // silently.
  useEffect(() => {
    if (step !== 'deposit' || !createdAt) return
    const tick = () => {
      const left = Math.max(0, Math.ceil((createdAt + DEPOSIT_WINDOW_MS - Date.now()) / 1000))
      setSecondsLeft(left)
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [step, createdAt])

  // Poll the order until it reaches a state nothing further will change.
  const { id: orderId, accessToken } = order ?? {}
  useEffect(() => {
    if (step !== 'deposit' || !orderId) return
    let cancelled = false
    let id: ReturnType<typeof setInterval> | undefined
    const poll = async () => {
      try {
        const s = await getOrderStatus(orderId, accessToken)
        if (cancelled) return
        setStatus(s.status)
        // Settled figures replace the quote: the payout follows what arrived, at
        // the rate when it settled, so a receipt showing the quote can disagree
        // with the recipient's own credit alert by a few naira.
        setOrder((prev) =>
          prev ? { ...prev, amountStableCoin: s.amountStableCoin, amountNGN: s.amountNGN } : prev,
        )
        if (isTerminal(s.status)) {
          clearInterval(id)
          forgetActiveOrder()
          if (!isFailure(s.status)) setStep('done')
        }
      } catch {
        /* a failed poll is not a failed order; the next tick tries again */
      }
    }
    id = setInterval(() => void poll(), 8000)
    void poll()
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [step, orderId, accessToken])

  async function copyDepositAddress() {
    if (!order) return
    await navigator.clipboard.writeText(order.walletAddress)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  const stepNumber = step === 'amount' ? 1 : step === 'bank' ? 2 : 3
  // The most the spending account can cash out at today's rate, in whole naira.
  const maxNGN = usdcBalance !== null && rate ? Math.floor(usdcBalance * rate) : null
  // Grouped as it is typed. The figure shrinks as it grows, so a large amount
  // stays inside the card on a phone instead of pushing it off the screen.
  const shownAmount = amountNGN ? Number(amountNGN).toLocaleString('en-NG') : ''
  const amountSize = shownAmount.length > 11 ? 30 : shownAmount.length > 8 ? 38 : 48
  const searching = bankQuery.trim().length > 0
  const statusText = (() => {
    const label = statusLabel(status)
    return label.charAt(0).toUpperCase() + label.slice(1)
  })()

  // An order that is open is still shown with its status. It is paid on mainnet.
  if (mainnetOnly && !order) {
    return (
      <div className="wallet-shell">
        <main className="wallet-main wallet-main--wide">
          <PageHeader title="Cash out to bank" />
          <div className="vw-panel vw-cashout-card" style={{ marginTop: 20, maxWidth: 640 }}>
            <p className="vw-cashout-strong">Switch to mainnet to cash out</p>
            <p className="vw-cashout-muted" style={{ marginTop: 6 }}>
              Cash out turns real USDC into real naira, so this only works on mainnet. There is no
              test mode. Switch network in Settings, then come back.
            </p>
          </div>
        </main>
      </div>
    )
  }

  if (probed && !available && !order) {
    return (
      <div className="wallet-shell">
        <main className="wallet-main wallet-main--wide">
          <PageHeader title="Cash out to bank" />
          <div className="vw-panel vw-cashout-card" style={{ marginTop: 20, maxWidth: 640 }}>
            <p className="vw-cashout-strong">Cash out is not available right now.</p>
            <p className="vw-cashout-muted" style={{ marginTop: 6 }}>
              The service that converts USDC to naira is not responding. Nothing has been sent and
              no order was created. Your balance is untouched.
            </p>
          </div>
        </main>
      </div>
    )
  }

  return (
    <div className="wallet-shell">
      <main className="wallet-main wallet-main--wide">
        <PageHeader title="Cash out to bank" />

        <div className="vw-split vw-split--main-first">
          <section className="vw-split__main" aria-label="Cash out">
            <div className="vw-panel vw-cashout-card">
              {/* Three segments, filled to the step reached. */}
              {step !== 'done' && (
                <ol className="vw-steps">
                  {['Amount', 'Bank account', 'Confirm'].map((label, i) => (
                    <li
                      key={label}
                      className={stepNumber >= i + 1 || step === 'deposit' ? 'is-reached' : undefined}
                      aria-current={stepNumber === i + 1 && step !== 'deposit' ? 'step' : undefined}
                    >
                      {label}
                    </li>
                  ))}
                </ol>
              )}

              {error && (
                <div className="vw-cashout-error" role="alert">
                  {error}
                </div>
              )}

              {step === 'amount' && (
                <>
                  <label className="vw-label" htmlFor="cashout-amount">They receive</label>
                  <div className="vw-cashout-amount">
                    <span className="vw-cashout-amount__cur" aria-hidden="true">₦</span>
                    <input
                      id="cashout-amount"
                      className="vw-cashout-amount__input"
                      style={{ fontSize: amountSize }}
                      value={shownAmount}
                      onChange={(e) => setAmountNGN(e.target.value.replace(/[^0-9]/g, '').slice(0, 12))}
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="0"
                      aria-label="Amount in naira"
                    />
                  </div>
                  <p className="vw-cashout-muted">
                    {rate === null
                      ? rateError
                        ? 'Rate unavailable right now.'
                        : <Pending width="17em" label="Fetching the current rate" />
                      : `You send about ${estimatedUsdc ? formatUsdc(estimatedUsdc) : '0.00'} USDC · ₦${rate.toLocaleString('en-NG')} per USDC`}
                  </p>

                  <div className="vw-cashout-chips">
                    {QUICK_AMOUNTS.map((v) => (
                      <button
                        key={v}
                        type="button"
                        className="vw-chip"
                        aria-pressed={ngn === v}
                        onClick={() => setAmountNGN(String(v))}
                      >
                        ₦{v.toLocaleString('en-NG')}
                      </button>
                    ))}
                    {maxNGN !== null && maxNGN > 0 && (
                      <button
                        type="button"
                        className="vw-chip"
                        aria-pressed={ngn === maxNGN}
                        onClick={() => setAmountNGN(String(maxNGN))}
                      >
                        Max · ₦{maxNGN.toLocaleString('en-NG')}
                      </button>
                    )}
                  </div>
                  <p className="vw-cashout-muted">
                    {usdcBalance === null
                      ? 'Balance unknown'
                      : `${formatUsdc(usdcBalance)} USDC available in your spending account`}
                  </p>

                  {walletUsdc && contractAddress && (
                    <div className="vw-cashout-move">
                      <HeldInWallet asset={walletUsdc} wallet={contractAddress} to="cash it out" moving={isMoving} error={moveError} onMove={() => void handleMoveFromWallet()} />
                    </div>
                  )}

                  <p className="vw-cashout-note">
                    The rate is locked for 10 minutes once the order is created.
                  </p>

                  <button
                    type="button"
                    className="vw-cta"
                    style={{ marginTop: 22 }}
                    onClick={() => { setIdempotencyKey(null); setStep('bank') }}
                    disabled={!(ngn > 0) || rate === null}
                  >
                    Continue
                  </button>
                </>
              )}

              {step === 'bank' && (
                <>
                  <div className="vw-cashout-field">
                    <div className="vw-cashout-field__head">
                      <label className="vw-label" htmlFor="cashout-account">Account number</label>
                      <span className="vw-cashout-counter">{accountNumber.length} / 10</span>
                    </div>
                    <input
                      id="cashout-account"
                      className="vw-field"
                      value={accountNumber}
                      onChange={(e) => {
                        setAccountNumber(e.target.value.replace(/[^0-9]/g, '').slice(0, 10))
                        clearVerification()
                      }}
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="0000000000"
                    />
                  </div>

                  <div className="vw-cashout-field">
                    <span className="vw-label">Bank</span>
                    {bankCode ? (
                      // Once a bank is chosen the others are noise, and leaving them up
                      // reads as "still choosing".
                      <div className="vw-bank-chosen">
                        <span className="vw-bank-chosen__name">
                          <BankMark code={bankCode} name={bankName(bankCode)} size={30} />
                          {bankName(bankCode)}
                        </span>
                        <button
                          type="button"
                          className="vw-link"
                          onClick={() => {
                            setBankCode('')
                            setBankQuery('')
                            clearVerification()
                          }}
                        >
                          Change
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="vw-bank-search">
                          <Search size={16} strokeWidth={2} aria-hidden="true" />
                          <input
                            value={bankQuery}
                            onChange={(e) => setBankQuery(e.target.value)}
                            placeholder="Search banks"
                            aria-label="Search banks"
                            autoComplete="off"
                          />
                          {searching && (
                            <button type="button" aria-label="Clear search" onClick={() => setBankQuery('')}>
                              <X size={13} strokeWidth={2.4} aria-hidden="true" />
                            </button>
                          )}
                        </div>

                        {searching ? (
                          <div className="vw-bank-results">
                            {filteredBanks.length > 0 ? (
                              filteredBanks.map((b) => (
                                <button
                                  key={b.code}
                                  type="button"
                                  className="vw-bank-row"
                                  onClick={() => {
                                    setBankCode(b.code)
                                    setBankQuery('')
                                  }}
                                >
                                  <BankMark code={b.code} name={b.name} size={32} />
                                  <span>
                                    {highlight(b.name, bankQuery.trim()).map((part, i) =>
                                      part.hit ? <strong key={i}>{part.text}</strong> : <span key={i}>{part.text}</span>,
                                    )}
                                  </span>
                                </button>
                              ))
                            ) : (
                              <p className="vw-cashout-muted" style={{ padding: '10px 2px' }}>
                                No bank matches “{bankQuery.trim()}”. Try the short name, like GTBank or UBA.
                              </p>
                            )}
                          </div>
                        ) : (
                          <>
                            {/* The six most people bank with are one tap; the search box
                                finds the rest. */}
                            <p className="vw-cashout-sub">Popular</p>
                            <div className="vw-bank-chips">
                              {POPULAR_BANKS.map((b) => (
                                <button
                                  key={b.code}
                                  type="button"
                                  className="vw-bank-chip"
                                  aria-label={b.name}
                                  onClick={() => setBankCode(b.code)}
                                >
                                  <BankMark code={b.code} name={b.name} size={24} />
                                  <span>{bankMark(b.code).short ?? b.name}</span>
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </div>

                  {/* The bank's own answer. It is the one fact on this step the user
                      did not type, and the only guard against paying a stranger. */}
                  {verified ? (
                    <div className="vw-cashout-verified" role="status">
                      <span className="vw-cashout-verified__label">Account verified</span>
                      <strong>{verified.accountName.toUpperCase()}</strong>
                      <span className="vw-cashout-muted">
                        Verified with {verified.bankName || bankName(verified.bankCode)}
                      </span>
                    </div>
                  ) : busy ? (
                    <div className="vw-cashout-verified vw-cashout-verified--pending" role="status">
                      <span className="vw-cashout-verified__label">Checking</span>
                      <span className="vw-cashout-muted">Asking the bank who owns this account…</span>
                    </div>
                  ) : null}

                  <div className="vw-cta-row">
                    <button
                      type="button"
                      className="vw-cta vw-cta--ghost"
                      onClick={() => { setIdempotencyKey(null); setStep('amount') }}
                    >
                      Back
                    </button>
                    <button type="button" className="vw-cta" onClick={() => setStep('review')} disabled={!verified}>
                      Continue
                    </button>
                  </div>
                </>
              )}

              {step === 'review' && verified && (
                <>
                  <div className="vw-cashout-figure">
                    <span className="vw-label">They receive</span>
                    <strong className="vw-cashout-figure__big">₦{ngn.toLocaleString('en-NG')}</strong>
                    <span className="vw-cashout-muted">
                      You send about {estimatedUsdc ? formatUsdc(estimatedUsdc) : '—'} USDC
                    </span>
                  </div>

                  <div className="vw-cashout-section vw-cashout-details">
                    <DetailRow label="Name" value={verified.accountName.toUpperCase()} />
                    <DetailRow
                      label="Bank"
                      value={
                        <span className="vw-cashout-row__bank">
                          <BankMark code={verified.bankCode} name={verified.bankName || bankName(verified.bankCode)} size={20} />
                          {verified.bankName || bankName(verified.bankCode)}
                        </span>
                      }
                    />
                    <DetailRow label="Account" value={verified.accountNumber} />
                    <DetailRow label="Rate" value={rate ? `₦${rate.toLocaleString('en-NG')} per USDC` : '—'} />
                  </div>

                  <div className="vw-cta-row">
                    <button
                      type="button"
                      className="vw-cta vw-cta--ghost"
                      onClick={() => { setIdempotencyKey(null); setStep('bank') }}
                      disabled={busy}
                    >
                      Back
                    </button>
                    <button type="button" className="vw-cta" onClick={handleCreateOrder} disabled={busy}>
                      {busy ? 'Creating order…' : 'Create order'}
                    </button>
                  </div>
                </>
              )}

              {step === 'deposit' && order && (
                <>
                  <div className="vw-cashout-figure">
                    <span className="vw-label">{paid ? 'You sent' : 'Send exactly'}</span>
                    <strong className="vw-cashout-figure__big">{order.amountStableCoin} USDC</strong>
                    <span className="vw-cashout-muted">
                      to receive about ₦{order.amountNGN.toLocaleString('en-NG')}
                    </span>
                  </div>

                  {(paid || doubt) && (
                    <div className="vw-cashout-section" role="status">
                      <span className="vw-label">Your payment</span>
                      <p className="vw-cashout-strong" style={{ marginTop: 6 }}>
                        {doubt
                          ? 'Your payment was sent, and nobody has confirmed it yet. Do not pay again: Veil keeps asking.'
                          : 'It is paid. You can close this page. It goes on by itself.'}
                      </p>
                      {(doubt?.hash ?? payHash) && <p style={{ marginTop: 6 }}><TxLink hash={(doubt?.hash ?? payHash)!} /></p>}
                    </div>
                  )}

                  {canPay && mainnetOnly && (
                    <p className="vw-cashout-note">
                      This order takes real USDC. Switch to mainnet in Settings to pay it.
                    </p>
                  )}

                  {canPay && !mainnetOnly && <div className="vw-cashout-section">
                    <span className="vw-label">Deposit address</span>
                    <p className="vw-cashout-address">{order.walletAddress}</p>
                    <div className="vw-cta-row vw-cta-row--stack">
                      <button type="button" className="vw-cta vw-cta--ghost" onClick={copyDepositAddress}>
                        {copied ? 'Copied' : 'Copy address'}
                      </button>
                      <button
                        type="button"
                        className="vw-cta"
                        onClick={() =>
                          router.push(
                            `/send?to=${encodeURIComponent(order.walletAddress)}&amount=${order.amountStableCoin}&asset=USDC&issuer=${getUsdcIssuer()}&lock=asset`,
                          )
                        }
                      >
                        Pay from wallet
                      </button>
                    </div>
                  </div>}

                  <div className="vw-cashout-section" role="status" aria-live="polite">
                    <span className="vw-label">Status</span>
                    <p className="vw-cashout-strong" style={{ marginTop: 6 }}>{statusText}</p>
                    {secondsLeft !== null && !paid && !doubt && !failed && (
                      <p className="vw-cashout-muted" style={{ marginTop: 2 }}>
                        {secondsLeft > 0
                          ? `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')} left to send`
                          : 'The deposit window has closed. Any USDC sent now is refunded to your wallet.'}
                      </p>
                    )}
                  </div>

                  {(failed || !doubt) && (
                    <button type="button" className="vw-cta vw-cta--ghost" style={{ marginTop: 22 }} onClick={startAnother}>
                      {!failed && paid ? 'Start another cash out' : canPay ? 'Cancel the order' : 'Start a new cash out'}
                    </button>
                  )}

                  {contractAddress && canPay && !mainnetOnly && (
                    <p className="vw-cashout-note">
                      Send from any wallet, not only this one. The address above accepts USDC on Stellar.
                    </p>
                  )}
                </>
              )}

              {step === 'done' && order && (
                <>
                  <div className="vw-cashout-figure">
                    <span className="vw-label">Paid out</span>
                    <strong className="vw-cashout-figure__big">₦{order.amountNGN.toLocaleString('en-NG')}</strong>
                  </div>
                  <div className="vw-cashout-section vw-cashout-details">
                    {verified && (
                      <>
                        <DetailRow label="To" value={verified.accountName.toUpperCase()} />
                        <DetailRow label="Bank" value={verified.bankName || bankName(verified.bankCode)} />
                        <DetailRow label="Account" value={verified.accountNumber} />
                      </>
                    )}
                    <DetailRow label="You sent" value={`${order.amountStableCoin} USDC`} />
                    <DetailRow label="Rate" value={`₦${order.rate.toLocaleString('en-NG')} per USDC`} />
                  </div>
                  <button type="button" className="vw-cta" style={{ marginTop: 22 }} onClick={() => router.push('/dashboard')}>
                    Done
                  </button>
                </>
              )}
            </div>
          </section>

          {/* Summary rail. Every figure that governs the payout, visible the
              whole way through, so nothing is only ever seen once on a step the
              user has already left behind. Dashes until a value is real: an
              invented placeholder here is a number about somebody's money. */}
          <aside className="vw-split__side" aria-label="Summary">
            <div className="vw-panel vw-cashout-summary">
              <div className="vw-label">Summary</div>
              <SummaryRow label="They receive" value={order ? `₦${order.amountNGN.toLocaleString('en-NG')}` : ngn > 0 ? `₦${ngn.toLocaleString('en-NG')}` : '—'} />
              <SummaryRow label="You send" value={order ? `${order.amountStableCoin} USDC` : estimatedUsdc ? `${formatUsdc(estimatedUsdc)} USDC` : '—'} />
              <SummaryRow label="Rate" value={(order?.rate ?? rate) ? `₦${(order?.rate ?? rate)!.toLocaleString('en-NG')} per USDC` : '—'} />
              <SummaryRow label="Bank" value={verified ? verified.bankName || bankName(verified.bankCode) : '—'} />
              <SummaryRow label="Account name" value={verified?.accountName.toUpperCase() ?? '—'} />
              <SummaryRow
                label="Deposit window"
                value={
                  secondsLeft === null
                    ? '10 min once created'
                    : secondsLeft > 0
                      ? `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')} left`
                      : 'Closed'
                }
              />
            </div>
          </aside>
        </div>
      </main>
    </div>
  )
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="vw-cashout-row">
      <span>{label}</span>
      <span className={value === '—' ? 'is-pending' : undefined}>{value}</span>
    </div>
  )
}

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="vw-cashout-row vw-cashout-row--detail">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  )
}
