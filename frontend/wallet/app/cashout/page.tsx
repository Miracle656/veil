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
import { CashOutsUnderWay } from '@/components/NairaOrders'
import { TxLink } from '@/components/ui/Job'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { useDepositsPaid } from '@/hooks/useDepositsPaid'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { NIGERIAN_BANKS, bankName } from '@/lib/nigerianBanks'
import { POPULAR_BANKS, bankMark, highlight } from '@/lib/bankMarks'
import { getNetwork, getNetworkName, getUsdcIssuer } from '@/lib/network'
import { isNairaNetwork } from '@/lib/ngn'
import { CASH_OUT_ORDER_TTL_SECONDS, cashOutStand, hasUsdc, isCashOutOver, orderSecondsLeft, type CashOutStand } from '@/lib/nairaOrderState'
import { keepNairaOrder, nairaOrders, wentIn, type NairaOrder } from '@/lib/nairaOrders'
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
  isOfframpAvailable,
  lastKnownAvailability,
  rememberActiveOrder,
  rememberDepositAddress,
  verifyBankAccount,
  type OfframpCoin,
  type OfframpOrder,
  type VerifiedBank,
} from '@/lib/offramp'

type Step = 'amount' | 'bank' | 'review' | 'deposit' | 'done'

const POLL_MS = 8_000
/** So many questions without an answer before the page says so. It goes on asking. */
const SILENT_AFTER = 3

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
 * How an order that is open is told: the same words as in the app. What has only begun is
 * told as begun, and nothing is called paid out here.
 *
 * `paid`: the USDC went into it, from here or from another wallet.
 */
function tell(stand: CashOutStand, paid: boolean): { heading: string; words: string } {
  const seen = paid ? 'Your USDC was sent. Veil does not know yet what became of it, and keeps asking.' : 'Veil has seen no USDC for it.'
  switch (stand) {
    case 'waiting':
      return paid
        ? { heading: 'On its way', words: 'Your USDC is sent. The naira go to the bank next.' }
        : { heading: 'Pay this now', words: 'Waiting for your USDC to come in.' }
    case 'bank':
      return { heading: 'On its way', words: 'Your USDC is there. The naira go to the bank now.' }
    case 'sent':
      return { heading: 'On its way to the bank', words: 'The bank was told to pay. Veil does not know yet that the naira are in the account.' }
    case 'returning':
      return { heading: 'On its way back', words: 'Your USDC is being sent back.' }
    case 'cancelling':
      return { heading: 'Being cancelled', words: paid ? 'The order is being cancelled. Your USDC is not back yet.' : 'The order is being cancelled. Do not pay it any more.' }
    case 'failed':
      return { heading: 'The payout failed', words: seen }
    case 'cancelled':
    case 'expired':
      return { heading: 'It was not paid out', words: seen }
    case 'unknown':
      return { heading: 'Not clear yet', words: paid ? 'Your USDC was sent. Veil does not understand how the order stands, and keeps asking.' : 'Veil does not understand how this order stands, so it offers no payment. It keeps asking.' }
    default:
      return { heading: 'On its way', words: 'It is under way.' }
  }
}

/** While one of these holds, the naira are still meant for the bank. */
const ON_THE_WAY: CashOutStand[] = ['waiting', 'bank', 'sent', 'moving']

/** What there is to do meanwhile. No time is promised, because nobody gives one. */
function meanwhile(stand: CashOutStand): string {
  if (stand === 'returning' || stand === 'cancelling') return 'You can close this page. Activity shows how it stands, under “In naira”, and the USDC when it is back. Do not pay this order again.'
  if (!ON_THE_WAY.includes(stand)) return 'You can close this page. Activity shows how it stands, under “In naira”. Look also at the messages of your bank.'
  return 'You can close this page. It goes on by itself, and Activity shows how it stands, under “In naira”. If it takes long, look first at the messages of your bank. Do not pay this order again.'
}

/** How an order ended. */
function toldAtTheEnd(stand: CashOutStand): { heading: string; words: string } {
  switch (stand) {
    case 'paid':
      return { heading: 'It is paid out', words: 'The naira are in the account.' }
    case 'returned':
      return { heading: 'It came back', words: 'Your USDC was sent back to your spending account.' }
    case 'expired':
      return { heading: 'This order is over', words: 'No USDC came in time, so no naira were paid.' }
    case 'cancelled':
      return { heading: 'It was cancelled', words: 'No naira were paid.' }
    default:
      return { heading: 'It did not work out', words: 'No naira were paid.' }
  }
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
  /** Whether the service has said how this order stands. An earlier one is not offered to pay before that. */
  const [answered, setAnswered] = useState(false)
  const [silent, setSilent] = useState(false)
  /** The USDC came in, as the service said once. */
  const [arrived, setArrived] = useState(false)
  const [bankKnown, setBankKnown] = useState<string | null>(null)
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
    const known = nairaOrders(feePayer).find((one) => one.kind === 'cashout' && one.orderId === kept.order.id)
    setPayHash(kept.payHash ?? known?.txHash ?? null)
    setArrived(!!known && wentIn(known))
    setBankKnown(known?.bankName ?? null)
    setStep('deposit')
  }, [feePayer])

  // What Send paid to the order's own address. Nothing more is offered to pay while
  // that is in doubt, nor once it went through.
  const paidBefore = useDepositsPaid(order?.walletAddress ?? null, getNetworkName())
  const doubt = paidBefore.find(({ is }) => is === 'sent') ?? null
  const landed = paidBefore.find(({ is }) => is === 'landed')?.hash ?? null
  /** Writes down what is known of the order, so that it stays in sight when this page is left. */
  const note = useCallback((of: OfframpOrder, madeAt: number, more: Partial<NairaOrder> = {}) => {
    if (!feePayer) return
    keepNairaOrder({
      kind: 'cashout',
      account: feePayer,
      orderId: of.id,
      amountNGN: of.amountNGN,
      amountCrypto: of.amountStableCoin,
      asset: CASH_OUT_COIN,
      time: madeAt,
      until: madeAt + CASH_OUT_ORDER_TTL_SECONDS * 1000,
      address: of.walletAddress,
      readToken: of.accessToken,
      ...more,
    })
  }, [feePayer])

  useEffect(() => {
    if (!landed || !order || !feePayer || !createdAt || payHash) return
    setPayHash(landed)
    rememberActiveOrder({ account: feePayer, order, createdAt, payHash: landed })
  }, [landed, order, feePayer, createdAt, payHash])
  useEffect(() => {
    if (step === 'deposit' && order && createdAt) note(order, createdAt, { txHash: payHash ?? undefined })
  }, [step, payHash, order, createdAt, note])

  const stand = cashOutStand(status)
  /** USDC went into it: paid from here, or the service said that they came. */
  const paid = payHash !== null || landed !== null || arrived || hasUsdc(stand)
  const waits = stand === 'waiting' && !paid && !doubt
  /** The address and the buttons are there only while the order waits and has time left. */
  const canPay = waits && answered && secondsLeft !== null && secondsLeft > 0
  const asking = waits && !answered
  const timeIsOver = waits && answered && secondsLeft === 0
  const told = asking
    ? {
        heading: 'Asking how it stands',
        words: silent
          ? 'You have a cash-out that was not over when you left. Veil cannot ask how it stands just now, and keeps trying. Do not pay it again.'
          : 'You have a cash-out that was not over when you left.',
      }
    : timeIsOver
      ? { heading: 'The ten minutes are over', words: 'Veil has seen no USDC for this order. Do not send USDC to its address any more. If you paid from another wallet, wait: Veil keeps asking.' }
      : tell(stand, paid || doubt !== null)

  // While USDC went into it, or may have, an order that failed is not over.
  const over = order !== null && isCashOutOver(stand, paid || doubt !== null)
  useEffect(() => {
    if (!over || step !== 'deposit') return
    forgetActiveOrder()
    setStep('done')
  }, [over, step])

  function startAnother() {
    forgetActiveOrder()
    setOrder(null)
    setStatus('initiated')
    setAnswered(false)
    setSilent(false)
    setArrived(false)
    setBankKnown(null)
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
      const at = Date.now()
      setOrder(created)
      setStatus(created.status || 'initiated')
      // One that was made at an earlier try has less time left: the service says since when it is open.
      setCreatedAt(created.replayed ? null : at)
      setAnswered(!created.replayed)
      setSilent(false)
      setArrived(false)
      setBankKnown(verified.bankName || bankName(verified.bankCode))
      setPayHash(null)
      setIdempotencyKey(null)
      rememberActiveOrder({ account: feePayer, order: created, createdAt: at })
      note(created, at, { status: created.status, bankName: verified.bankName || bankName(verified.bankCode) })
      // So Activity can call this "Sent to cash out" instead of "Sent".
      rememberDepositAddress(created.walletAddress)
      setStep('deposit')
    } catch (err) {
      setError(
        err instanceof OfframpUnavailable
          ? 'The service did not answer, so Veil does not know whether the order was made. Nothing is paid. Press the button again: it goes on with the same order.'
          : errorMessage(err),
      )
    } finally {
      setBusy(false)
    }
  }

  // The deposit clock. Without a visible countdown the screen reads as "working
  // on it" when in fact it is waiting for the user, and the window closes
  // silently.
  useEffect(() => {
    if (step !== 'deposit' || !createdAt) return
    const tick = () => setSecondsLeft(orderSecondsLeft(createdAt))
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [step, createdAt])

  // Asked until it is known how it ended.
  const { id: orderId, accessToken, replayed } = order ?? {}
  useEffect(() => {
    if (step !== 'deposit' || !orderId || !feePayer) return
    let cancelled = false
    let unanswered = 0
    const poll = async () => {
      try {
        const s = await getOrderStatus(orderId, accessToken)
        if (cancelled) return
        unanswered = 0
        setSilent(false)
        // An answer without a word says nothing: the last one stays.
        if (!s.status) return
        setStatus(s.status)
        setAnswered(true)
        if (hasUsdc(cashOutStand(s.status))) setArrived(true)
        const since = s.createdAt ? new Date(s.createdAt).getTime() : NaN
        if (replayed && Number.isFinite(since)) setCreatedAt(since)
        // Settled figures replace the quote: the payout follows what arrived, at
        // the rate when it settled, so a receipt showing the quote can disagree
        // with the recipient's own credit alert by a few naira.
        setOrder((prev) => prev && { ...prev, amountStableCoin: s.amountStableCoin || prev.amountStableCoin, amountNGN: s.amountNGN || prev.amountNGN })
        keepNairaOrder({ kind: 'cashout', account: feePayer, orderId, status: s.status, amountNGN: s.amountNGN || undefined, amountCrypto: s.amountStableCoin || undefined })
      } catch {
        // A question without an answer says nothing about the order.
        unanswered += 1
        if (!cancelled && unanswered >= SILENT_AFTER) setSilent(true)
      }
    }
    const id = setInterval(() => void poll(), POLL_MS)
    void poll()
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [step, orderId, accessToken, replayed, feePayer])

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
              The service that converts USDC to naira is not responding, so no new order can be made.
            </p>
            <CashOutsUnderWay account={feePayer} on />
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
                  {/* A paid one stays in sight while another is made. */}
                  <CashOutsUnderWay account={feePayer} on={!mainnetOnly} />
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
                    <span className="vw-label">{payHash ? 'You sent' : canPay ? 'Send exactly' : 'The order was for'}</span>
                    <strong className="vw-cashout-figure__big">{order.amountStableCoin} USDC</strong>
                    <span className="vw-cashout-muted">
                      {ON_THE_WAY.includes(stand) && !timeIsOver ? 'Into the bank, about' : 'About'} ₦{order.amountNGN.toLocaleString('en-NG')}
                    </span>
                  </div>

                  {(payHash || doubt) && (
                    <div className="vw-cashout-section" role="status">
                      <span className="vw-label">Your payment</span>
                      <p className="vw-cashout-strong" style={{ marginTop: 6 }}>
                        {doubt ? 'Your payment was sent, and nobody has confirmed it yet. Do not pay again: Veil keeps asking.' : 'It is paid.'}
                      </p>
                      <p style={{ marginTop: 6 }}><TxLink hash={(doubt?.hash ?? payHash)!} /></p>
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

                  {!(doubt && stand === 'waiting') && (
                    <div className="vw-cashout-section" role="status" aria-live="polite">
                      <p className="vw-cashout-strong">{told.heading}</p>
                      <p className="vw-cashout-muted" style={{ marginTop: 6 }}>{told.words}</p>
                      {canPay && (
                        <p className="vw-cashout-muted" style={{ marginTop: 2 }}>
                          {`${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')} left to send`}
                        </p>
                      )}
                      {silent && !asking && (
                        <p className="vw-cashout-muted" style={{ marginTop: 6 }}>Veil cannot ask how it stands just now. It keeps trying.</p>
                      )}
                    </div>
                  )}
                  {(paid || doubt) && <p className="vw-cashout-note">{meanwhile(stand)}</p>}

                  {(doubt ? !ON_THE_WAY.includes(stand) : !asking || silent) && (
                    <button type="button" className="vw-cta vw-cta--ghost" style={{ marginTop: 22 }} onClick={startAnother}>
                      {paid ? 'Start another cash out' : canPay ? 'Cancel the order' : 'Start a new cash out'}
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
                  <div className="vw-cashout-figure" role="status">
                    <span className="vw-label">{toldAtTheEnd(stand).heading}</span>
                    {stand === 'paid' && <strong className="vw-cashout-figure__big">₦{order.amountNGN.toLocaleString('en-NG')}</strong>}
                    <span className="vw-cashout-muted">{toldAtTheEnd(stand).words}</span>
                  </div>
                  <div className="vw-cashout-section vw-cashout-details">
                    {stand === 'paid' && (
                      <>
                        {verified && <DetailRow label="To" value={verified.accountName.toUpperCase()} />}
                        {bankKnown && <DetailRow label="Bank" value={bankKnown} />}
                        {verified && <DetailRow label="Account" value={verified.accountNumber} />}
                        <DetailRow label="Rate" value={`₦${order.rate.toLocaleString('en-NG')} per USDC`} />
                      </>
                    )}
                    <DetailRow label={payHash ? 'You sent' : 'The order was for'} value={`${order.amountStableCoin} USDC`} />
                    <DetailRow label="Reference" value={order.id} />
                  </div>
                  {stand !== 'paid' && stand !== 'returned' && (
                    <p className="vw-cashout-note">
                      If you sent USDC for it from another wallet, look in Activity within two days. It shows there, under “In naira”, what the service says of this order.
                    </p>
                  )}
                  <button type="button" className="vw-cta" style={{ marginTop: 22 }} onClick={() => router.push('/dashboard')}>
                    Done
                  </button>
                  <button type="button" className="vw-cta vw-cta--ghost" style={{ marginTop: 10 }} onClick={startAnother}>
                    Start a new cash out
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
              <SummaryRow label={order && stand !== 'paid' && (!ON_THE_WAY.includes(stand) || timeIsOver) ? 'The order was for' : 'They receive'} value={order ? `₦${order.amountNGN.toLocaleString('en-NG')}` : ngn > 0 ? `₦${ngn.toLocaleString('en-NG')}` : '—'} />
              <SummaryRow label={payHash ? 'You sent' : order && !canPay ? 'In USDC' : 'You send'} value={order ? `${order.amountStableCoin} USDC` : estimatedUsdc ? `${formatUsdc(estimatedUsdc)} USDC` : '—'} />
              <SummaryRow label="Rate" value={(order?.rate ?? rate) ? `₦${(order?.rate ?? rate)!.toLocaleString('en-NG')} per USDC` : '—'} />
              <SummaryRow label="Bank" value={verified ? verified.bankName || bankName(verified.bankCode) : bankKnown ?? '—'} />
              <SummaryRow label="Account name" value={verified?.accountName.toUpperCase() ?? '—'} />
              <SummaryRow
                label="Deposit window"
                value={
                  secondsLeft === null
                    ? order ? '—' : '10 min once created'
                    : canPay
                      ? `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')} left`
                      : timeIsOver ? 'Closed' : '—'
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
