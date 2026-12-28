'use client'

/**
 * Buy crypto with naira — the port of `frontend/mobile/app/buy-ngn.tsx`.
 *
 * Nothing here signs anything. Linq gives us a Nigerian account number, the
 * user transfers naira from their own bank app, and Linq delivers the crypto to
 * their classic address. That is why this works on a wallet that has never been
 * deployed and on a browser that cannot run a passkey ceremony: receiving needs
 * no contract and no signature.
 *
 * Three rules carried over from mobile, each of which cost something to learn:
 *
 *   - **Mainnet only.** A `G…` address is valid on both networks, so a testnet
 *     order would take real naira and deliver real crypto to an address this
 *     session never shows.
 *   - **The rate is per coin and fetched immediately before the order.** It
 *     used to be naira per *dollar* for every asset, which priced XLM at about
 *     five times its worth — ₦1,000 bought 0.6 XLM instead of 3.6.
 *   - **Delivery goes to the classic `G…` fee payer, never the `C…` wallet.**
 *     Linq pays by classic operation, which cannot name a contract.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { Card, PageHeader, Pending, PrimaryAction, SectionLabel } from '@/components/ui/primitives'
import { TxLink } from '@/components/ui/Job'
import { Support } from '@/components/naira/Support'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { ensureFeePayer } from '@/lib/feePayer'
import { keepNairaOrder, nairaOrders } from '@/lib/nairaOrders'
import {
  createOnrampOrder,
  getCustomerRef,
  getCustomerStatus,
  getOnrampRate,
  getOnrampStatus,
  isNairaKycMismatch,
  isNairaNetwork,
  forgetOnrampOrder,
  isNairaVerified,
  retryWhileBusy,
  isProviderBusy,
  BUSY_ORDER_MESSAGE,
  loadOnrampOrder,
  rememberOnrampOrder,
  secondsUntil,
  setNairaVerified,
  type NairaCoin,
  type OnrampOrder,
} from '@/lib/ngn'
import {
  DELIVERED_COIN,
  XLM_KEPT_BACK,
  convertPath,
  loadBuyWant,
  onrampStage,
  rememberBuyWant,
  usdcBuyLine,
  type OnrampStage,
  type BuyWant,
} from '@/lib/nairaBuy'
import {
  AutoConvertError,
  approveAutoConvert,
  approvedFee,
  autoConvertedIn,
  autoConvertToUsdc,
  markAutoConverted,
  quoteBuyInUsdc,
  quoteConvertFee,
  shouldAutoConvert,
  type AutoConvertResult,
} from '@/lib/nairaAutoConvert'
import { horizonErrorMessage } from '@/lib/horizonError'
import { requirePasskey } from '@/lib/passkeyAuth'
import type { PlatformFee } from '@/lib/platformFee'
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from '@/lib/txUnconfirmed'

type Step = 'amount' | 'pay' | 'done'
/** Where the automatic XLM → USDC swap is, once the order has settled. */
type Convert =
  | { state: 'idle' }
  | { state: 'working' }
  | { state: 'done'; result: AutoConvertResult }
  | { state: 'failed'; reason: string }
  | { state: 'unconfirmed'; hash: string }
  /** Sent when this page was open before. */
  | { state: 'before'; hash: string }

// What the person wants to hold. The naira service delivers XLM only, so
// choosing USDC buys XLM and then offers the conversion (lib/nairaBuy.ts).
const COINS: { id: BuyWant; label: string }[] = [
  { id: 'usdc', label: 'USDC' },
  { id: 'xlm', label: 'XLM' },
]

const POLL_MS = 10_000

/** The stages in which nobody has to send anything, and how each is told: the same words as in the app. */
function tell(stage: OnrampStage, code: string): { heading: string; words: string } | null {
  switch (stage) {
    case 'moving':
      return { heading: 'On its way', words: `The order is under way. Your ${code} comes into your balance by itself.` }
    case 'returning':
      return { heading: 'On its way back', words: 'Your naira are being sent back. Look at the messages of your bank.' }
    case 'returned':
      return { heading: 'Your naira went back', words: 'They were sent back to the bank they came from. Look at the messages of your bank.' }
    case 'cancelling':
      return { heading: 'Being cancelled', words: 'The order is being cancelled. Do not send anything to its account any more.' }
    case 'failed':
      return { heading: 'The order failed', words: 'Do not send anything to its account. If you sent the transfer, Veil does not know yet what became of it, and keeps asking.' }
    case 'expired':
      return { heading: 'The time is over', words: 'Veil has seen no transfer for this order. If you sent it already, do not send it again: a bank transfer can take longer, and Veil goes on looking.' }
    case 'unclear':
      return { heading: 'Not clear yet', words: 'Veil does not understand how this order stands, so it asks for no transfer. It keeps asking. If you sent it already, do not send it again.' }
    default:
      return null
  }
}

/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(BuyWithNairaPage, <PageHeader title="Buy with naira" />)

function BuyWithNairaPage() {
  const router = useRouter()

  const mainnetOnly = !isNairaNetwork()
  const [verified, setVerified] = useState<boolean | null>(null)
  const [mismatch, setMismatch] = useState(false)
  const [customerRef, setCustomerRef] = useState<string | null>(null)
  const [deliveryAddress, setDeliveryAddress] = useState<string | null>(null)
  /** The spending account could not be opened, so there is nowhere for the crypto to go. */
  const [noAccount, setNoAccount] = useState(false)

  const [want, setWant] = useState<BuyWant>('usdc')
  const coin: NairaCoin = DELIVERED_COIN
  const [ngn, setNgn] = useState('')
  const [rate, setRate] = useState<number | null>(null)
  const [rateError, setRateError] = useState(false)
  /** One more each time the person asks for the rate again. */
  const [rateTry, setRateTry] = useState(0)
  const [step, setStep] = useState<Step>('amount')
  const [order, setOrder] = useState<OnrampOrder | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [secondsLeft, setSecondsLeft] = useState(0)
  const [convert, setConvert] = useState<Convert>({ state: 'idle' })
  // What the payment service last said about this order, and when we asked.
  const [payStatus, setPayStatus] = useState('pending')
  const [checkedAt, setCheckedAt] = useState<number | null>(null)
  const [checking, setChecking] = useState(false)
  /** One swap per order, whatever React does with the effect below. */
  const convertStarted = useRef(false)

  // The order settled and the person approved the conversion when they placed
  // it: wait for the XLM, then swap it to USDC. A failure leaves the XLM where
  // it is and falls back to the Convert button.
  useEffect(() => {
    if (step !== 'done' || !order || want !== 'usdc') return
    if (convertStarted.current) return
    const before = autoConvertedIn(order.orderId)
    if (before) {
      convertStarted.current = true
      setConvert({ state: 'before', hash: before })
      return
    }
    if (!shouldAutoConvert(order.orderId)) return
    convertStarted.current = true
    setConvert({ state: 'working' })
    const veilFee = approvedFee(order.orderId)
    void autoConvertToUsdc(order.amountStableCoin, { veilFee, onSending: (hash) => markAutoConverted(order.orderId, hash) })
      .then((result) => {
        markAutoConverted(order.orderId, result.hash)
        setConvert({ state: 'done', result })
      })
      .catch((err: unknown) => {
        // It may have gone through, so it is not offered again.
        if (err instanceof UnconfirmedTransactionError) {
          markAutoConverted(order.orderId, err.hash)
          setConvert({ state: 'unconfirmed', hash: err.hash })
          return
        }
        // It did not go through, so the approval stands as it was.
        if (autoConvertedIn(order.orderId)) approveAutoConvert(order.orderId, veilFee)
        const reason =
          err instanceof AutoConvertError
            ? err.message
            : horizonErrorMessage(err) ?? 'The swap did not go through. Your XLM is safe in your wallet.'
        setConvert({ state: 'failed', reason })
      })
  }, [step, order, want])

  useEffect(() => {
    const local = isNairaVerified()
    setVerified(local)
    setMismatch(isNairaKycMismatch())
    const ref = getCustomerRef()
    setCustomerRef(ref)

    // A live order outlives this component. Someone who left for their banking
    // app and came back has an account number to pay and a clock running on it.
    const pending = loadOnrampOrder()
    if (pending) {
      setWant(loadBuyWant())
      setOrder(pending)
      setSecondsLeft(secondsUntil(pending.expiresAt))
      setPayStatus(pending.status || 'pending')
      setStep('pay')
    }

    // The local flag is per browser, so someone who verified in the app looks
    // unverified here. Linq is the authority and this read costs no
    // verification attempt, so ask rather than send them back through a
    // one-time check they have already passed.
    if (!local && ref) {
      void getCustomerStatus(ref)
        .then((status) => {
          if (status.verified) {
            setNairaVerified(true)
            setVerified(true)
          }
        })
        // Unreachable or rate-limited: fall back to the local answer, which is
        // the cautious one — it offers verification rather than hiding it.
        .catch(() => undefined)
    }
    // The classic G-account Linq can actually pay. `ensureFeePayer` is
    // idempotent and already runs on the dashboard, so this is usually a
    // cache read rather than a fresh ceremony.
    void ensureFeePayer(undefined, { passive: true })
      .catch(() => null)
      .then((kp) => {
        setDeliveryAddress(kp?.publicKey() ?? null)
        setNoAccount(!kp)
      })
  }, [])

  // The rate is indicative until the order locks it, and it is per coin.
  useEffect(() => {
    if (mainnetOnly) return
    let cancelled = false
    setRate(null)
    setRateError(false)
    getOnrampRate(coin)
      .then((r) => !cancelled && setRate(r))
      .catch(() => !cancelled && setRateError(true))
    return () => {
      cancelled = true
    }
  }, [coin, mainnetOnly, rateTry])

  useEffect(() => {
    if (!order) return
    const tick = () => setSecondsLeft(secondsUntil(order.expiresAt))
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [order])

  // Ask the payment service where the order is. Used by the timer below and
  // by the "Check now" button, so the person is never left guessing.
  const shown = useRef<string | null>(null)
  useEffect(() => { shown.current = order?.orderId ?? null }, [order])
  const checkOrder = useCallback(async () => {
    if (!order || !customerRef) return
    setChecking(true)
    try {
      const s = await getOnrampStatus(customerRef, order.orderId)
      // The person may have begun another one meanwhile.
      if (shown.current !== order.orderId) return
      setCheckedAt(Date.now())
      // An answer without a word says nothing: the last one stays.
      if (!s.status) return
      setPayStatus(s.status)
      if (deliveryAddress) keepNairaOrder({ kind: 'buy', account: deliveryAddress, orderId: order.orderId, status: s.status })
      const now = onrampStage(s.status, 1)
      if (now === 'done' || now === 'returned') {
        // It is over: the account must not be offered again.
        forgetOnrampOrder()
        if (now === 'done') setStep('done')
      } else rememberOnrampOrder({ ...order, status: s.status })
    } catch {
      // A failed check is not a failed order. Keep the last answer and try again.
    } finally {
      setChecking(false)
    }
  }, [order, customerRef, deliveryAddress])

  // An order that is in no list yet is written down, so that it stays in sight whatever happens to this page.
  useEffect(() => {
    if (!order || !deliveryAddress) return
    if (nairaOrders(deliveryAddress).some((one) => one.kind === 'buy' && one.orderId === order.orderId)) return
    const now = Date.now()
    const until = new Date(order.expiresAt).getTime() || now
    keepNairaOrder({
      kind: 'buy',
      account: deliveryAddress,
      orderId: order.orderId,
      customerRef: order.customerRef || customerRef || undefined,
      amountNGN: order.amountNgn,
      amountCrypto: order.amountStableCoin,
      asset: coin,
      status: payStatus,
      time: Math.min(now, until),
      until,
    })
  }, [order, deliveryAddress, customerRef, coin, payStatus])

  // Asked until the service says that the crypto went out, or that the naira went back.
  const over = onrampStage(payStatus, 1) === 'returned'
  useEffect(() => {
    if (!order || !customerRef || step !== 'pay' || over) return
    void checkOrder()
    const id = setInterval(() => void checkOrder(), POLL_MS)
    return () => clearInterval(id)
  }, [order, customerRef, step, checkOrder, over])

  const stage = onrampStage(payStatus, secondsLeft)
  const told = tell(stage, coin.toUpperCase())

  /** What somebody who chose USDC still needs this page for. */
  const comeBack = want === 'usdc' && order
    ? `Come back to this page when the XLM is there: ${shouldAutoConvert(order.orderId) ? 'Veil swaps it to USDC here.' : 'you can swap it to USDC from here.'}`
    : null

  /** Begins anew. The earlier order stays in Activity, where Veil goes on asking about it. */
  const startNew = () => {
    forgetOnrampOrder()
    convertStarted.current = false
    setConvert({ state: 'idle' })
    setOrder(null)
    setPayStatus('pending')
    setCheckedAt(null)
    setError(null)
    setStep('amount')
  }

  const amountNgn = Number(ngn.replace(/[^\d.]/g, ''))
  const estimated = rate && amountNgn > 0 ? amountNgn / rate : null

  // Someone buying USDC is told about how much USDC, not only how much XLM
  // the naira buys on the way. Asked a moment after they stop typing.
  const [usdcQuote, setUsdcQuote] = useState<number | null>(null)
  const [quoting, setQuoting] = useState(false)
  /** Veil's own fee for that swap. It is on the screen before the passkey is asked for, and is the one that is taken. Undefined while it is asked for. */
  const [veilFee, setVeilFee] = useState<PlatformFee | null | undefined>(null)
  useEffect(() => {
    setUsdcQuote(null)
    setVeilFee(null)
    if (want !== 'usdc' || estimated === null) {
      setQuoting(false)
      return
    }
    let cancelled = false
    setQuoting(true)
    setVeilFee(undefined)
    const timer = setTimeout(() => {
      quoteConvertFee(estimated)
        .then((fee) => !cancelled && setVeilFee(fee))
        .catch(() => !cancelled && setVeilFee(null))
      quoteBuyInUsdc(estimated)
        .then((q) => !cancelled && setUsdcQuote(q))
        .catch(() => !cancelled && setUsdcQuote(null))
        .finally(() => !cancelled && setQuoting(false))
    }, 500)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [want, estimated])

  const createOrder = useCallback(async () => {
    if (!customerRef || !deliveryAddress || !(amountNgn > 0)) return
    setBusy(true)
    setError(null)
    // Asked for first, while this is still the tap: browsers refuse a passkey
    // prompt that comes after waiting on the network. Approving here is what
    // lets the swap run by itself later. If the person closes the prompt, or
    // this browser cannot show it, the order still goes ahead and they get
    // the Convert button instead.
    let approved = false
    if (want === 'usdc') {
      try {
        await requirePasskey()
        approved = true
      } catch {
        approved = false
      }
    }
    try {
      // Fetched again here, deliberately: the number locked into the order must
      // be the one quoted seconds ago, not one held while the user typed.
      // The payment service shares one limit between all its users and now
      // and then answers "busy". That clears in seconds and nothing was
      // created, so wait and try again here instead of sending the person
      // back to the button, and to a second passkey prompt.
      const fresh = await retryWhileBusy(() => getOnrampRate(coin))
      setRate(fresh)
      const created = await retryWhileBusy(() =>
        createOnrampOrder({
          customerRef,
          amountStableCoin: Number((amountNgn / fresh).toFixed(7)),
          walletAddress: deliveryAddress,
          rate: fresh,
          coin,
        }),
      )
      rememberOnrampOrder(created)
      rememberBuyWant(want)
      const now = Date.now()
      keepNairaOrder({
        kind: 'buy',
        account: deliveryAddress,
        orderId: created.orderId,
        customerRef: created.customerRef || customerRef,
        amountNGN: created.amountNgn,
        amountCrypto: created.amountStableCoin,
        asset: coin,
        status: created.status,
        time: now,
        until: new Date(created.expiresAt).getTime() || now,
      })
      setPayStatus(created.status || 'pending')
      if (approved) approveAutoConvert(created.orderId, veilFee ?? null)
      setOrder(created)
      setSecondsLeft(secondsUntil(created.expiresAt))
      setStep('pay')
    } catch (err) {
      setError(
        isProviderBusy(err)
          ? BUSY_ORDER_MESSAGE
          : err instanceof Error ? err.message : 'Could not create the order.',
      )
    } finally {
      setBusy(false)
    }
  }, [customerRef, deliveryAddress, amountNgn, coin, want, veilFee])

  if (mainnetOnly) {
    return (
      <>
        <PageHeader title="Buy with naira" />
        <Card className="mt-[26px] max-w-[560px]">
          <p className="text-[15px] font-semibold text-fg mb-2">Switch to mainnet to buy</p>
          <p className="text-[13px] leading-relaxed text-muted">
            Buying converts real naira into real crypto, so this only works on mainnet — there
            is no test mode. Switch network in Settings, then come back.
          </p>
        </Card>
      </>
    )
  }

  return (
    <>
      <PageHeader title="Buy with naira" />

      <div className="mt-[26px] max-w-[560px] flex flex-col gap-5">
        {mismatch && (
          <Card className="border-[rgba(220,38,38,0.35)]">
            <p className="text-[15px] font-semibold text-fg mb-2">
              Your identity check needs support
            </p>
            <p className="text-[13px] leading-relaxed text-muted mb-3">
              Your NIN is verified against a different customer reference, so orders on this
              one are refused. Veil&apos;s support can re-bind it.
            </p>
            <Support reference={customerRef} />
          </Card>
        )}

        {verified === false && !mismatch && (
          <Card>
            <p className="text-[15px] font-semibold text-fg mb-2">Verify once first</p>
            <p className="text-[13px] leading-relaxed text-muted mb-5">
              Nigerian rules require a one-time identity check before you can buy. It takes a
              minute and you will not be asked again.
            </p>
            <PrimaryAction onClick={() => router.push('/verify?returnTo=/buy-ngn')}>
              Verify my identity
            </PrimaryAction>
          </Card>
        )}

        {verified && !mismatch && step === 'amount' && (
          <Card>
            <SectionLabel>You pay</SectionLabel>
            <div className="flex gap-2 mt-4 mb-4">
              {COINS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setWant(c.id)}
                  className={`px-4 py-2 rounded-pill text-[13px] border transition-colors ${
                    want === c.id
                      ? 'bg-gold text-near-black border-gold font-semibold'
                      : 'border-line text-muted hover:text-fg'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <input
              inputMode="decimal"
              value={ngn}
              onChange={(e) => setNgn(e.target.value.replace(/[^\d.]/g, ''))}
              placeholder="₦ amount"
              className="w-full bg-field border border-line rounded-[14px] px-4 py-3 text-fg text-[20px] outline-none focus:border-gold"
            />
            {want === 'usdc' && rate !== null && (
              <p className="text-[15px] font-semibold text-fg mt-3" data-testid="usdc-estimate">
                {usdcBuyLine({ boughtXlm: estimated, usdcQuote, quoting })}
              </p>
            )}
            <p className={`text-[13px] text-muted ${want === 'usdc' && rate !== null ? 'mt-1' : 'mt-3'}`}>
              {rate === null
                ? rateError
                  ? (
                    <>
                      Rate unavailable right now.{' '}
                      <button type="button" className="underline text-fg" onClick={() => setRateTry((n) => n + 1)}>
                        Try again
                      </button>
                    </>
                  )
                  : <Pending width="17em" label="Fetching the current rate" />
                : want === 'usdc'
                  ? `Your naira buys ≈ ${estimated ? estimated.toFixed(4) : '0.00'} XLM first @ ₦${rate.toLocaleString('en-NG')} / XLM`
                  : `You get ≈ ${estimated ? estimated.toFixed(coin === 'xlm' ? 4 : 2) : '0.00'} ${coin.toUpperCase()} @ ₦${rate.toLocaleString('en-NG')} / ${coin.toUpperCase()}`}
            </p>
            {want === 'usdc' && (
              <p className="text-[12px] leading-relaxed text-muted mt-2">
                Naira buys XLM first, and Veil swaps it to USDC for you as soon as it arrives.
                You approve that now with your passkey. About {XLM_KEPT_BACK} XLM stays behind to
                keep your account open and pay network fees. The USDC you end up with depends on
                the price at that moment.
                {veilFee && ` Veil's fee for the swap is ${veilFee.amount} ${veilFee.assetCode}.`}
              </p>
            )}
            {!deliveryAddress && (
              <p className="text-[12px] text-muted mt-2">
                {noAccount ? (
                  <>
                    Veil could not open your spending account, which receives your crypto. Go to{' '}
                    <Link href="/dashboard" className="veil-inline text-fg">Home</Link> and tap “Set up fee-payer”, then come back.
                  </>
                ) : (
                  'Setting up the account that receives your crypto…'
                )}
              </p>
            )}
            {error && <p className="text-[13px] text-[rgba(220,38,38,0.9)] mt-3">{error}</p>}
            <div className="mt-6">
              <PrimaryAction
                disabled={busy || !(amountNgn > 0) || rate === null || !deliveryAddress || veilFee === undefined}
                onClick={() => void createOrder()}
              >
                {busy ? 'Creating order…' : 'Continue'}
              </PrimaryAction>
            </div>
          </Card>
        )}

        {/* The account is there only while the order waits for the transfer and has time left. */}
        {step === 'pay' && order && stage === 'waiting' && (
          <Card>
            <SectionLabel>Transfer from your bank</SectionLabel>
            <p className="text-[13px] leading-relaxed text-muted mt-3 mb-5">
              Send exactly ₦{order.amountNgn.toLocaleString('en-NG')} to the account below from
              your own bank app. If you sent it already, do not send it a second time.
            </p>
            <Detail label="Bank" value={order.bankName} />
            <Detail label="Account number" value={order.accountNumber} mono />
            <Detail label="Account name" value={order.accountName} />
            <Detail label="Amount" value={`₦${order.amountNgn.toLocaleString('en-NG')}`} />
            <Detail label="You get, about" value={`${order.amountStableCoin} ${coin.toUpperCase()}`} />
            {amountNgn > 0 && Math.abs(order.amountNgn - amountNgn) >= 1 && (
              <p className="text-[13px] leading-relaxed text-fg mt-4">
                {`The order came out at ₦${order.amountNgn.toLocaleString('en-NG')}, not the ₦${amountNgn.toLocaleString('en-NG')} you typed.`}
              </p>
            )}
            <p className="text-[12px] text-muted mt-4">
              {`This account stops accepting the payment in ${Math.floor(secondsLeft / 60)}m ${secondsLeft % 60}s.`}
            </p>
          </Card>
        )}

        {step === 'pay' && order && (
          <Card>
            <div role="status">
              <p className="text-[15px] font-semibold text-fg">{told ? told.heading : 'Waiting for your transfer'}</p>
              {!told && <Progress stage="waiting" wantsUsdc={want === 'usdc'} convert={convert.state} />}
              <p className="text-[13px] leading-relaxed text-muted mt-3 mb-2">
                {told ? told.words : `This page asks every 10 seconds. ${comeBack ? 'You can leave it meanwhile.' : 'You can leave and come back.'}`}
                {comeBack && (stage === 'waiting' || stage === 'moving') && ` ${comeBack}`}
              </p>
            </div>
            {stage === 'expired' && (
              <p className="text-[13px] leading-relaxed text-[rgba(220,38,38,0.9)] mb-2">
                {`Do not send money to ${order.accountNumber}, ${order.bankName}, any more.`}
              </p>
            )}
            {told && <Detail label="The order was for" value={`₦${order.amountNgn.toLocaleString('en-NG')}`} />}
            <Detail label="Order reference" value={order.orderId} mono />
            {!over && <div className="flex items-center justify-between gap-4 mt-4">
              <span className="text-[12px] text-muted">
                {checkedAt ? `Last checked ${new Date(checkedAt).toLocaleTimeString()}` : 'Checking…'}
              </span>
              <button
                type="button"
                disabled={checking}
                onClick={() => void checkOrder()}
                className="text-[13px] text-accent underline disabled:opacity-50"
              >
                {checking ? 'Checking…' : 'Check now'}
              </button>
            </div>}
            {told && deliveryAddress && (
              <>
                {!over && (
                  <p className="text-[12px] leading-relaxed text-muted mt-4">
                    You can close this page. Activity shows how it stands, under “In naira”.
                    {comeBack && ['moving', 'unclear', 'expired'].includes(stage) && ' If you start a new order, the XLM of this one stays XLM. You can swap it on Swap.'}
                  </p>
                )}
                <button type="button" onClick={startNew} className="block w-full text-center text-[13px] text-muted hover:text-fg mt-4">
                  Start a new order
                </button>
              </>
            )}
          </Card>
        )}

        {step === 'done' && order && (
          <Card>
            <p className="text-[15px] font-semibold text-fg mb-2">Sent to you</p>
            <div className="mb-4">
              <Progress stage="done" wantsUsdc={want === 'usdc'} convert={convert.state} />
            </div>
            <p className="text-[13px] leading-relaxed text-muted mb-5">
              {`The order says that your ${order.amountStableCoin} ${coin.toUpperCase()} is sent. Your balance shows it when it is there.`}
            </p>
            {want === 'usdc' && order && convert.state === 'working' ? (
              <p className="text-[13px] leading-relaxed text-muted">
                Swapping your XLM to USDC. This can take a minute or two while the XLM arrives.
                Keep this page open.
              </p>
            ) : want === 'usdc' && order && convert.state === 'done' ? (
              <>
                <p className="text-[13px] leading-relaxed text-muted mb-5">
                  Done. {convert.result.soldXlm.replace(/\.?0+$/, '')} XLM was swapped for about{' '}
                  {Number(convert.result.quotedUsdc).toFixed(2)} USDC. The rest of the XLM stays in
                  your wallet for fees.
                </p>
                <PrimaryAction onClick={() => router.push('/dashboard')}>Back to wallet</PrimaryAction>
              </>
            ) : want === 'usdc' && order && convert.state === 'unconfirmed' ? (
              <>
                <p className="text-[15px] font-semibold text-fg mb-2">Swap sent, not confirmed yet</p>
                <p role="status" className="text-[13px] leading-relaxed text-muted mb-3">{UNCONFIRMED_MESSAGE}</p>
                <p className="mb-5"><TxLink hash={convert.hash} /></p>
                <PrimaryAction onClick={() => router.push('/dashboard')}>Back to wallet</PrimaryAction>
              </>
            ) : want === 'usdc' && order && convert.state === 'before' ? (
              <>
                <p role="status" className="text-[13px] leading-relaxed text-muted mb-3">
                  Your XLM was already sent to be swapped to USDC. The transaction says how it went.
                </p>
                <p className="mb-5"><TxLink hash={convert.hash} /></p>
                <PrimaryAction onClick={() => router.push('/dashboard')}>Back to wallet</PrimaryAction>
              </>
            ) : want === 'usdc' && order ? (
              <>
                {convert.state === 'failed' && (
                  <p role="alert" className="text-[13px] leading-relaxed text-[rgba(220,38,38,0.9)] mb-3">
                    {convert.reason}
                  </p>
                )}
                <p className="text-[13px] leading-relaxed text-muted mb-5">
                  You asked for USDC. Give the XLM a minute to arrive, then convert it. About{' '}
                  {XLM_KEPT_BACK} XLM stays behind to keep your account open and pay network fees.
                </p>
                <PrimaryAction onClick={() => router.push(convertPath(order.amountStableCoin))}>
                  Convert to USDC
                </PrimaryAction>
                <button
                  type="button"
                  onClick={() => router.push('/dashboard')}
                  className="block w-full text-center text-[13px] text-muted hover:text-fg mt-4"
                >
                  Keep it as XLM
                </button>
              </>
            ) : (
              <PrimaryAction onClick={() => router.push('/dashboard')}>Back to wallet</PrimaryAction>
            )}
          </Card>
        )}
      </div>
    </>
  )
}

/**
 * The order as a short list of steps, so the person can see where it is:
 * what is finished, what is happening now and what is still to come.
 */
function Progress({
  stage,
  wantsUsdc,
  convert,
}: {
  stage: 'waiting' | 'done'
  wantsUsdc: boolean
  convert: Convert['state']
}) {
  const steps: { label: string; state: 'done' | 'now' | 'todo' | 'stopped' | 'unknown' | 'sent' }[] = [
    { label: 'You send the naira', state: stage === 'done' ? 'done' : 'now' },
    { label: 'XLM sent to your wallet', state: stage === 'done' ? 'done' : 'todo' },
  ]
  if (wantsUsdc) {
    steps.push({
      label: 'Swapped to USDC',
      state:
        convert === 'done' ? 'done' : convert === 'working' ? 'now' : convert === 'failed' ? 'stopped' : convert === 'unconfirmed' ? 'unknown' : convert === 'before' ? 'sent' : 'todo',
    })
  }
  const note = { done: ' · done', now: ' · in progress', stopped: ' · stopped', unknown: ' · not confirmed yet', sent: ' · sent', todo: '' }
  const dot = {
    done: 'bg-gold',
    now: 'bg-gold animate-pulse',
    stopped: 'bg-[rgba(220,38,38,0.9)]',
    unknown: 'bg-gold',
    sent: 'bg-gold',
    todo: 'bg-field',
  }
  return (
    <ol className="mt-4 flex flex-col gap-[10px]">
      {steps.map((s) => (
        <li key={s.label} className="flex items-center gap-3 text-[13px]">
          <span aria-hidden="true" className={`inline-block w-[10px] h-[10px] rounded-full shrink-0 ${dot[s.state]}`} />
          <span className={s.state === 'todo' ? 'text-muted' : 'text-fg'}>
            {s.label}
            <span className="text-muted">{note[s.state]}</span>
          </span>
        </li>
      ))}
    </ol>
  )
}

function Detail({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex justify-between items-center gap-4 py-[10px] border-b border-line last:border-b-0">
      <span className="text-[13px] text-muted">{label}</span>
      <span
        className={`text-[14px] text-fg text-right break-all ${mono ? 'font-mono tracking-wide' : ''}`}
      >
        {value}
      </span>
    </div>
  )
}
