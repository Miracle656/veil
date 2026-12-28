'use client'

/**
 * Bills & airtime — buy airtime from crypto.
 *
 * This is the web wallet's bills surface, using the same `/ngn/bills` routes
 * the mobile app uses. The naira conversion leg shipped, and POST `/ngn/bills`
 * is implemented in wraith.
 *
 * Flow matches frontend/mobile/app/airtime.tsx:
 * 1. Reserve first, spend second: Reserving locks the rate and gets the deposit
 *    address. A reservation failure costs nothing.
 * 2. The user signs with their passkey to send crypto from the wallet. The
 *    platform fee is applied through the same spend path as other wallet flows.
 * 3. A paid order is told as it stands (lib/nairaOrderState.ts) and asked about
 *    until the airtime was sent or the money is back. It is there again when the
 *    page is opened later. What nobody confirmed is not promised.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'

import { AccentCard, Card, PageHeader, PrimaryAction, SectionLabel } from '@/components/ui/primitives'
import { Support } from '@/components/naira/Support'
import { previewBillSpendFee, sendBillPayment } from '@/lib/billSpend'
import { AIRTIME_CAMPAIGN, isAirtimeFeeFree } from '@/lib/festive'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { isPurchaseOver, plainOrderStatus, purchaseStand, type PurchaseStand } from '@/lib/nairaOrderState'
import {
  getBillStatus,
  getCustomerRef,
  getCustomerStatus,
  getOnrampRate,
  isNairaKycMismatch,
  isNairaNetwork,
  isNairaVerified,
  payBill,
  setNairaVerified,
  type NairaCoin,
} from '@/lib/ngn'
import type { PlatformFee } from '@/lib/platformFee'
import { inclusionFee } from '@/lib/fees'
import { getNetworkName } from '@/lib/network'
import { ORDER_IN_DOUBT, forgetTrade, keepTrade, sentTrade, tradeOutcome, type SentTrade } from '@/lib/unconfirmed'
import { formatUnits } from '@/lib/yield/units'
import { validateIdentifierBeforeConfirm } from '@/lib/billCategories'
import { detectNetwork, MOBILE_NETWORKS } from '@/lib/nigerianNetworks'
import {
  forgetBillOrder,
  getBillOrder,
  getBillOrders,
  isBillOrderAsked,
  noteBillPaid,
  recheckPendingBillOrders,
  saveBillOrder,
  updateBillOrderStatus,
  type PersistedBillOrder,
} from '@/lib/billOrders'
import { beginTx, endTx } from '@/lib/txState'
import { UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { TxLink } from '@/components/ui/Job'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { walletLocal, walletSession } from '@/lib/walletStorage'

/** `open`: a paid order that is asked about. `over`: it is known how it ended. */
type Step = 'form' | 'confirm' | 'paying' | 'open' | 'over'

const POLL_MS = 10_000
/** So many questions without an answer before the page says so. It goes on asking. */
const SILENT_AFTER = 3
/** How often a payment that nobody confirmed is looked up. */
const LOOK_UP_EVERY_MS = 4_000
/** An order that goes on this long is no longer opened by itself. It stays in the list. */
const OPENED_BY_ITSELF_MS = 86_400_000

const LAST_ONE_PAID =
  'The payment for your last top-up went through, so nothing more was paid now. See what became of it under Recent purchases, then buy again if you still want to.'

const QUICK_AMOUNTS = [200, 500, 1000, 2000]

const NETWORKS = MOBILE_NETWORKS

function naira(n: number): string {
  return `₦${n.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`
}

/** What is paid, rounded up and never down. */
function price(amount: number, coin: string): string {
  const digits = coin === 'xlm' ? 4 : 2
  return `${(Math.ceil(Number((amount * 10 ** digits).toFixed(4))) / 10 ** digits).toFixed(digits)} ${coin.toUpperCase()}`
}

/** How a paid order is told: the same words as in the app. What has only begun is told as begun, and no time is promised. */
function tell(stand: PurchaseStand, code: string): { heading: string; words: string; meanwhile: string } {
  const activity = 'You can close this page. Activity shows how it stands, under “In naira”'
  switch (stand) {
    case 'returning':
      return { heading: 'On its way back', words: `Your ${code} is being sent back.`, meanwhile: `${activity}, and the ${code} when it is back.` }
    case 'cancelling':
      return { heading: 'Being cancelled', words: `The order is being cancelled. Your ${code} is not back yet.`, meanwhile: `${activity}, and the ${code} when it is back.` }
    case 'failed':
      return { heading: 'The top-up failed', words: `Your ${code} was sent. Veil does not know yet what became of it, and keeps asking.`, meanwhile: `${activity}.` }
    default:
      return {
        heading: 'On its way',
        words: stand === 'waiting' ? `Your ${code} is sent. The airtime comes next.` : 'It is under way.',
        meanwhile: `You can close this page. It goes on by itself, and Activity shows how it stands, under “In naira”. If it takes long, look first at that phone: the airtime may be there already. Do not pay again.`,
      }
  }
}

/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(BillsPage, <PageHeader title="Bills & airtime" />)

function BillsPage() {
  const router = useRouter()

  const mainnetOnly = !isNairaNetwork()

  const [step, setStep] = useState<Step>('form')
  const [error, setError] = useState<string | null>(null)
  // It stands above the form, which is taller than a phone.
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'center' })
  }, [error])

  const [provider, setProvider] = useState<string>('MTN')
  const [providerTouched, setProviderTouched] = useState(false)
  const [phone, setPhone] = useState('')
  const [amountNGN, setAmountNGN] = useState('')
  const [coin, setCoin] = useState<NairaCoin>('usdc')

  const [rate, setRate] = useState<number | null>(null)
  const [rateState, setRateState] = useState<'loading' | 'ready' | 'failed'>('loading')

  const [customerRef, setCustomerRef] = useState<string | null>(null)
  const [feePayerAddress, setFeePayerAddress] = useState<string | null>(null)
  const [mismatch, setMismatch] = useState(false)

  /** The order that is paid, as this browser keeps it. */
  const [order, setOrder] = useState<PersistedBillOrder | null>(null)
  /** Its payment was sent, and the network has not said whether it went through. */
  const [doubt, setDoubt] = useState<SentTrade | null>(null)
  const [silent, setSilent] = useState(false)
  /** Undefined while it is asked for. */
  const [veilFee, setVeilFee] = useState<PlatformFee | null | undefined>()
  // December: Veil's own fee on airtime is waived. Read after the page loads,
  // so the server and the browser never disagree about the date, and held for
  // the visit so the preview and the payment are told the same thing.
  const [feeFree, setFeeFree] = useState(false)
  useEffect(() => setFeeFree(isAirtimeFeeFree()), [])
  const [waitingForPasskey, setWaitingForPasskey] = useState(false)
  const [tokenCopied, setTokenCopied] = useState(false)
  const [recentOrders, setRecentOrders] = useState<PersistedBillOrder[]>([])

  const refreshOrders = useCallback(() => {
    try {
      const orders = getBillOrders()
      setRecentOrders(orders)
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    refreshOrders()
    void recheckPendingBillOrders().then((updated) => {
      setRecentOrders(updated)
    }).catch(() => undefined)
  }, [refreshOrders])

  const phoneDigits = useMemo(() => phone.replace(/\D/g, ''), [phone])
  const detected = useMemo(() => detectNetwork(phone), [phone])

  // A detected network wins until the user overrides it
  useEffect(() => {
    if (detected && !providerTouched) setProvider(detected)
  }, [detected, providerTouched])

  useEffect(() => {
    setMismatch(isNairaKycMismatch())
    const ref = getCustomerRef()
    setCustomerRef(ref)

    const secret = walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
    if (secret) {
      try {
        setFeePayerAddress(Keypair.fromSecret(secret).publicKey())
      } catch {
        /* invalid secret falls back */
      }
    } else {
      const pub = walletLocal.getItem('veil_signer_public_key')
      if (pub) setFeePayerAddress(pub)
    }

    if (ref && !isNairaVerified()) {
      void getCustomerStatus(ref)
        .then((s) => {
          if (s.verified) {
            setNairaVerified(true)
          }
        })
        .catch(() => undefined)
    }
  }, [])

  const loadRate = useCallback(async () => {
    if (mainnetOnly) return
    setRateState('loading')
    try {
      const r = await getOnrampRate(coin)
      setRate(r)
      setRateState('ready')
    } catch {
      setRate(null)
      setRateState('failed')
    }
  }, [mainnetOnly, coin])

  useEffect(() => {
    void loadRate()
  }, [loadRate])

  const ngn = Number(amountNGN.replace(/[^\d]/g, '')) || 0
  const code = coin.toUpperCase()
  const cost = rate && ngn > 0 ? ngn / rate : 0

  // Preview fee on confirm step
  useEffect(() => {
    if (step !== 'confirm' || cost <= 0 || !feePayerAddress) {
      setVeilFee(undefined)
      return
    }
    let cancelled = false
    setVeilFee(undefined)
    void previewBillSpendFee({
      amount: String(cost),
      coin,
      feePayerAddress,
      noVeilFee: feeFree,
    })
      .then((f) => {
        if (!cancelled) setVeilFee(f)
      })
      .catch(() => {
        if (!cancelled) setVeilFee(null)
      })

    return () => {
      cancelled = true
    }
  }, [step, cost, coin, feePayerAddress, feeFree])

  /** Shows an order that is paid, or may be. */
  const show = useCallback((kept: PersistedBillOrder, inDoubt: SentTrade | null = null) => {
    setError(null)
    setSilent(false)
    setTokenCopied(false)
    setOrder(kept)
    setDoubt(inDoubt)
    setStep(!inDoubt && isPurchaseOver(purchaseStand(kept.status), true) ? 'over' : 'open')
  }, [])

  // One that is under way is there again when the page is opened, in the place of a blank form.
  useEffect(() => {
    if (mainnetOnly || !feePayerAddress) return
    const sent = sentTrade(getNetworkName(), feePayerAddress, 'airtime')
    const unsure = sent && getBillOrder(sent.what)
    if (unsure) return show(unsure, sent)
    const goesOn = getBillOrders().find((one) =>
      one.category === 'airtime' && one.txHash && isBillOrderAsked(one) && purchaseStand(one.status) !== 'failed' && Date.now() - one.time < OPENED_BY_ITSELF_MS)
    if (goesOn) show(goesOn)
  }, [mainnetOnly, feePayerAddress, show])

  // Asked until the airtime was sent or the money is back.
  const openId = step === 'open' ? order?.orderId : undefined
  const askedAs = order?.customerRef
  useEffect(() => {
    if (!openId || !askedAs) return
    let here = true
    let unanswered = 0
    const ask = async () => {
      try {
        const { status, token, prepaidToken } = await getBillStatus(askedAs, openId)
        if (!here) return
        unanswered = 0
        setSilent(false)
        // An answer without a word says nothing: the last one stays.
        if (!status) return
        const kept = updateBillOrderStatus(openId, status, token ?? prepaidToken)
        setOrder((one) => one && { ...one, status, token: kept?.token ?? token ?? prepaidToken ?? one.token })
        refreshOrders()
      } catch {
        unanswered += 1
        if (here && unanswered >= SILENT_AFTER) setSilent(true)
      }
    }
    void ask()
    const timer = setInterval(() => void ask(), POLL_MS)
    return () => {
      here = false
      clearInterval(timer)
    }
  }, [openId, askedAs, refreshOrders])

  // It was sent, or it came back: then its payment went through as well, whatever the network has said so far.
  const ended = step === 'open' && order !== null && isPurchaseOver(purchaseStand(order.status), true)
  useEffect(() => {
    if (!ended) return
    if (doubt && feePayerAddress) forgetTrade(getNetworkName(), feePayerAddress, doubt.hash, 'airtime')
    setDoubt(null)
    setStep('over')
  }, [ended, doubt, feePayerAddress])

  // A payment that nobody confirmed is looked up until the network says what became of it.
  useEffect(() => {
    if (step !== 'open' || !doubt || !feePayerAddress) return
    let here = true
    let timer: ReturnType<typeof setTimeout>
    const network = getNetworkName()
    const look = async () => {
      const became = await tradeOutcome(network, doubt)
      if (!here) return
      if (!became) {
        timer = setTimeout(() => void look(), LOOK_UP_EVERY_MS)
        return
      }
      forgetTrade(network, feePayerAddress, doubt.hash, 'airtime')
      setDoubt(null)
      if (became === 'went-through') {
        noteBillPaid(doubt.what, doubt.hash)
        setOrder((one) => one && { ...one, txHash: doubt.hash })
      } else {
        forgetBillOrder(doubt.what)
        refreshOrders()
        setOrder(null)
        setError('Your payment did not go through, and nothing left your wallet. You can pay again.')
        setStep('form')
      }
    }
    void look()
    return () => {
      here = false
      clearTimeout(timer)
    }
  }, [step, doubt, feePayerAddress, refreshOrders])

  const buyAgain = () => {
    setStep('form')
    setAmountNGN('')
    setOrder(null)
    setDoubt(null)
    setError(null)
    refreshOrders()
    void loadRate()
  }

  const phoneValid = phoneDigits.length === 11 && phoneDigits.startsWith('0')

  const continueFromForm = useCallback(async () => {
    const validation = await validateIdentifierBeforeConfirm('airtime', phone, { provider })
    if (!validation.valid) {
      setError(validation.error ?? 'Please check the phone number.')
      return
    }
    setError(null)
    if (!isNairaVerified()) {
      router.push('/verify?returnTo=/bills')
      return
    }
    setStep('confirm')
  }, [router, phone, provider])

  const pay = useCallback(async () => {
    if (!customerRef || !feePayerAddress || !rate || ngn <= 0 || veilFee === undefined) return
    const signerSecret =
      walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
    if (!signerSecret) {
      setError('Signing key not found. Ensure your wallet is unlocked.')
      return
    }

    beginTx()
    setStep('paying')
    setError(null)
    /** The order that is made and not paid. */
    let unpaid: string | null = null

    try {
      const amountStableCoin = Number((ngn / rate).toFixed(7))

      // One that nobody confirmed comes first: it may be this very top-up.
      const network = getNetworkName()
      const before = sentTrade(network, feePayerAddress, 'airtime')
      if (before) {
        const became = await tradeOutcome(network, before)
        if (!became) throw new Error(ORDER_IN_DOUBT)
        forgetTrade(network, feePayerAddress, before.hash, 'airtime')
        if (became === 'went-through') {
          noteBillPaid(before.what, before.hash)
          // Said once: the person may be buying it a second time. The list of purchases is with the form.
          refreshOrders()
          setError(LAST_ONE_PAID)
          setStep('form')
          return
        }
        forgetBillOrder(before.what)
      }

      // 1. Reserve first
      const order = await payBill({
        customerRef,
        billCategory: 'airtime',
        provider,
        customerId: phoneDigits,
        amountNgn: ngn,
        amountStableCoin,
        rate,
        coin,
        refundAddress: feePayerAddress,
      })

      unpaid = order.id
      // Written down before it is paid, so that it is there again whatever happens to this page.
      const kept: PersistedBillOrder = {
        orderId: order.id,
        customerRef,
        category: 'airtime',
        provider,
        identifier: phoneDigits,
        amount: ngn,
        amountCrypto: amountStableCoin,
        asset: coin,
        status: order.status || 'pending',
        time: Date.now(),
      }
      saveBillOrder({ ...kept })

      // 2. Spend second
      setWaitingForPasskey(true)
      let sent: SentTrade | null = null
      let hash: string | null = null
      try {
        hash = await sendBillPayment({
          destination: order.wallet,
          amount: amountStableCoin,
          coin,
          signerSecret,
          veilFee,
          onSending: ({ hash, until }) => {
            sent = { hash, until, what: order.id }
            keepTrade(network, feePayerAddress, sent, 'airtime')
          },
        })
      } catch (err: unknown) {
        if (!(err instanceof UnconfirmedTransactionError)) {
          if (sent) forgetTrade(network, feePayerAddress, (sent as SentTrade).hash, 'airtime')
          throw err
        }
        // It may have been paid, so the order is followed as if it was: paying again would be a second order.
        sent ??= { hash: err.hash, until: err.validUntil, what: order.id }
      }
      unpaid = null
      if (hash) {
        noteBillPaid(order.id, hash)
        forgetTrade(network, feePayerAddress, hash, 'airtime')
        show({ ...kept, txHash: hash })
      } else show(kept, sent)
      setWaitingForPasskey(false)
      refreshOrders()
    } catch (err) {
      setWaitingForPasskey(false)
      // Nothing left the wallet, so this order is nothing that was bought.
      if (unpaid) forgetBillOrder(unpaid)
      // Cancelling returns to the confirmation with the order intact and no
      // error banner. No crypto left the wallet.
      if (isPasskeyCancellation(err)) {
        setError(null)
        setStep('confirm')
        return
      }
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      setStep('confirm')
    } finally {
      endTx()
    }
  }, [customerRef, feePayerAddress, rate, ngn, phoneDigits, provider, coin, veilFee, refreshOrders, show])

  if (mainnetOnly) {
    return (
      <>
        <PageHeader title="Bills & airtime" />
        <div className="flex gap-5 mt-[26px] items-start max-xl:flex-col">
          <Card className="flex-1 max-w-[560px]">
            <p className="text-[15px] font-semibold text-fg mb-2">Switch to mainnet to buy airtime</p>
            <p className="text-[13px] leading-relaxed text-muted">
              Top-ups are vended against real crypto, so this only works on mainnet — there is
              no test mode. Switch network in Settings, then come back.
            </p>
          </Card>
        </div>
      </>
    )
  }

  return (
    <>
      <PageHeader title="Bills & airtime" />

      <div className="flex gap-5 mt-[26px] items-start max-xl:flex-col">
        <div className="flex-1 min-w-0 flex flex-col gap-5 w-full">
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

          {/* Active Service Category */}
          {step !== 'open' && step !== 'over' && <Card>
            <SectionLabel>Pay for</SectionLabel>
            <div className="grid grid-cols-4 max-md:grid-cols-2 gap-3 mt-[18px]">
              <div
                tabIndex={0}
                role="button"
                aria-pressed="true"
                aria-label="Airtime - All networks"
                className="bg-[rgba(253,218,36,0.08)] border border-[rgba(253,218,36,0.35)] rounded-[18px] px-4 py-[18px] flex flex-col gap-[5px] cursor-pointer"
              >
                <div className="text-[17px] text-accent">☎</div>
                <div className="text-sm font-semibold mt-1 whitespace-nowrap text-fg">Airtime</div>
                <div className="text-[11px] text-muted whitespace-nowrap">
                  All networks
                </div>
              </div>
            </div>
          </Card>}

          {error && (
            <div ref={errorRef} role="alert" className="bg-[rgba(255,77,77,0.1)] border border-[rgba(255,77,77,0.35)] rounded-[18px] px-5 py-4">
              <p className="text-[13px] leading-relaxed text-[#FF4D4D] m-0">{error}</p>
            </div>
          )}

          {/* ── b1 · form ─────────────────────────────────────────────────── */}
          {feeFree && step === 'form' && (
            <AccentCard tone="gold">
              <SectionLabel>{AIRTIME_CAMPAIGN.eyebrow}</SectionLabel>
              <p className="font-lora text-[22px] text-fg mt-1 mb-2">{AIRTIME_CAMPAIGN.title}</p>
              <p className="text-[13px] leading-relaxed text-muted">{AIRTIME_CAMPAIGN.body}</p>
              <p className="text-[13px] leading-relaxed text-muted mt-1">{AIRTIME_CAMPAIGN.reward}</p>
            </AccentCard>
          )}

          {step === 'form' && (
            <Card>
              <div className="flex flex-col gap-6">
                <div>
                  <SectionLabel>Network</SectionLabel>
                  <div className="flex gap-2 flex-wrap mt-3">
                    {NETWORKS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => {
                          setProvider(n)
                          setProviderTouched(true)
                        }}
                        className={`px-4 py-2.5 rounded-[12px] text-[13px] font-medium border transition-colors ${
                          provider === n
                            ? 'bg-gold text-near-black border-gold font-semibold'
                            : 'border-line bg-card text-muted hover:text-white hover:border-line'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <SectionLabel>Phone number</SectionLabel>
                  <div className="mt-2.5">
                    <input
                      data-testid="airtime-phone-input"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value.replace(/[^\d]/g, '').slice(0, 11))}
                      placeholder="0803 512 4471"
                      inputMode="numeric"
                      className="w-full bg-field border border-line rounded-[14px] px-4 py-3.5 text-fg text-[19px] font-mono tracking-wider outline-none focus:border-gold transition-colors"
                    />
                    <p className="text-[12px] text-muted mt-2">
                      {detected
                        ? `${detected} number, detected from ${phoneDigits.slice(0, 4)}${
                            providerTouched && provider !== detected ? ` — sending to ${provider}` : ''
                          }`
                        : 'Numbers get ported, so check the network above matches.'}
                    </p>
                  </div>
                </div>

                <div>
                  <SectionLabel>Amount</SectionLabel>
                  <div className="flex items-center gap-2 mt-2.5 bg-field border border-line rounded-[14px] px-4 py-3 focus-within:border-gold transition-colors">
                    <span className="text-[24px] font-semibold text-muted">₦</span>
                    <input
                      data-testid="airtime-amount-input"
                      value={amountNGN}
                      onChange={(e) => setAmountNGN(e.target.value.replace(/[^\d]/g, ''))}
                      placeholder="0"
                      inputMode="numeric"
                      className="w-full bg-transparent border-none text-fg text-[24px] font-semibold outline-none"
                    />
                  </div>
                  <div className="flex gap-2 flex-wrap mt-3">
                    {QUICK_AMOUNTS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setAmountNGN(String(q))}
                        className={`px-3 py-1.5 rounded-pill text-[12px] border transition-colors ${
                          ngn === q
                            ? 'bg-[rgba(253,218,36,0.12)] border-[rgba(253,218,36,0.5)] text-accent font-semibold'
                            : 'border-line bg-card text-muted hover:text-white'
                        }`}
                      >
                        ₦{q.toLocaleString('en-NG')}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <SectionLabel>Pay with</SectionLabel>
                  <div className="flex gap-2 mt-2.5">
                    {(['usdc', 'xlm'] as NairaCoin[]).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setCoin(c)}
                        className={`flex-1 py-2.5 rounded-[12px] text-[13px] font-semibold border transition-colors uppercase ${
                          coin === c
                            ? 'bg-gold text-near-black border-gold'
                            : 'border-line bg-card text-muted hover:text-white'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bg-card border border-line rounded-[14px] p-4 flex justify-between items-center">
                  <span className="text-[13px] text-muted">Costs</span>
                  <div className="text-right">
                    <span className="text-[15px] font-semibold text-fg font-mono">
                      {rateState === 'ready' && cost > 0
                        ? price(cost, coin)
                        : rateState === 'loading'
                          ? 'Checking…'
                          : '—'}
                    </span>
                    {rate && (
                      <div className="text-[11px] text-muted mt-0.5">
                        @ ₦{rate.toLocaleString('en-NG', { maximumFractionDigits: 2 })} / {code}
                      </div>
                    )}
                    {rateState === 'failed' && (
                      <button
                        type="button"
                        onClick={() => void loadRate()}
                        className="text-[12px] text-accent hover:underline block mt-1"
                      >
                        Rate unavailable — try again
                      </button>
                    )}
                  </div>
                </div>

                <PrimaryAction
                  data-testid="airtime-continue-btn"
                  disabled={!phoneValid || ngn <= 0 || rateState !== 'ready'}
                  onClick={continueFromForm}
                >
                  Continue
                </PrimaryAction>
              </div>
            </Card>
          )}

          {step === 'form' && recentOrders.length > 0 && (
            <Card>
              <div className="flex justify-between items-center mb-3">
                <SectionLabel>Recent purchases</SectionLabel>
                <button
                  type="button"
                  onClick={() => {
                    void recheckPendingBillOrders()
                      .then((u) => setRecentOrders(u))
                      .catch(() => undefined)
                  }}
                  className="text-[12px] text-accent hover:underline cursor-pointer"
                >
                  Refresh
                </button>
              </div>
              <div className="flex flex-col divide-y divide-line">
                {recentOrders.map((ord) => {
                  const { label, tone } = plainOrderStatus(ord.status, 'bill')
                  return (
                    <div key={ord.orderId} className="py-3 flex flex-col gap-2">
                      <div className="flex justify-between items-center">
                        <div>
                          <span className="text-[13px] font-semibold text-fg uppercase">
                            {ord.provider ? `${ord.provider} · ` : ''}
                            {ord.category}
                          </span>
                          <span className="text-[12px] font-mono text-muted ml-2">
                            {ord.identifier}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-[13px] font-semibold text-fg">
                            ₦{ord.amount.toLocaleString('en-NG')}
                          </span>
                          <span className="text-[11px] font-mono text-accent ml-2">
                            {ord.amountCrypto
                              ? price(ord.amountCrypto, ord.asset)
                              : ''}
                          </span>
                        </div>
                      </div>

                      <div className="flex justify-between items-center text-[12px]">
                        <span
                          className={
                            tone === 'done' ? 'text-[#00D092]' : tone === 'pending' ? 'text-accent' : 'text-red-400'
                          }
                        >
                          {label}
                        </span>
                        {ord.txHash && isBillOrderAsked(ord) && (
                          <button type="button" className="text-accent hover:underline cursor-pointer" onClick={() => show(ord)}>
                            See how it stands
                          </button>
                        )}
                        <span className="text-muted font-mono text-[11px]">
                          {new Date(ord.time).toLocaleDateString('en-NG', {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </span>
                      </div>

                      {ord.token && (
                        <div className="bg-card border border-line rounded-[10px] p-2.5 flex justify-between items-center mt-1">
                          <div>
                            <div className="text-[12px] font-medium text-muted">
                              Prepaid token
                            </div>
                            <div className="text-[13px] font-mono font-bold text-accent tracking-wide mt-0.5 select-all">
                              {ord.token}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(ord.token!)
                            }}
                            className="px-2.5 py-1 rounded-[8px] bg-card hover:bg-field text-[11px] text-muted hover:text-white border border-line transition-colors cursor-pointer"
                          >
                            Copy
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </Card>
          )}

          {/* ── b2 · confirm ──────────────────────────────────────────────── */}
          {step === 'confirm' && (
            <div className="flex flex-col gap-5">
              <Card>
                <p className="text-[14px] text-muted">
                  {naira(ngn)} airtime to {phoneDigits} costs
                </p>
                <p className="font-lora italic font-semibold text-[32px] text-fg mt-1">
                  {price(cost, coin)}
                </p>
              </Card>

              <Card>
                <div className="flex flex-col divide-y divide-line">
                  <DetailRow label="Network" value={provider} />
                  <DetailRow label="Phone" value={phoneDigits} mono />
                  <DetailRow label="Paid from" value={`${code} balance`} />
                  <DetailRow label="Network fee" value={`${formatUnits(BigInt(inclusionFee()) * (veilFee ? 2n : 1n))} XLM`} mono />
                  {feeFree ? (
                    <DetailRow label="Veil fee" value={AIRTIME_CAMPAIGN.feeRow} />
                  ) : veilFee !== null ? (
                    <DetailRow
                      label="Veil fee"
                      value={veilFee ? `${veilFee.amount} ${veilFee.assetCode}` : '…'}
                      mono
                    />
                  ) : null}
                </div>
              </Card>

              <div className="bg-card border border-line rounded-[18px] p-4">
                <p className="text-[13px] leading-relaxed text-muted m-0">
                  Nothing is paid yet. Airtime cannot be taken back from a phone, so look at the
                  number once more.
                </p>
              </div>

              <div className="flex flex-col gap-3">
                <PrimaryAction
                  data-testid="airtime-pay-btn"
                  disabled={veilFee === undefined}
                  onClick={() => void pay()}
                >
                  Pay {price(cost, coin)}
                </PrimaryAction>
                <button
                  type="button"
                  onClick={() => setStep('form')}
                  className="w-full text-center text-[13px] text-muted hover:text-fg py-2 transition-colors"
                >
                  Back to edit
                </button>
              </div>
            </div>
          )}

          {/* ── b3 · paying / passkey / status polling ─────────────────────── */}
          {step === 'paying' && (
            <Card>
              <div className="flex flex-col gap-6 py-4 items-center text-center">
                <div className="w-12 h-12 rounded-full border-2 border-gold border-t-transparent animate-spin mb-2" />
                <div>
                  <h2 className="text-[20px] font-semibold text-fg mb-2">
                    {waitingForPasskey ? 'Confirm with your passkey' : 'Making the order'}
                  </h2>
                  <p
                    data-testid="airtime-wait-text"
                    className="text-[14px] leading-relaxed text-muted max-w-[420px]"
                  >
                    {waitingForPasskey
                      ? 'Approve the spend using Face ID, fingerprint, or device PIN.'
                      : 'Nothing is paid yet.'}
                  </p>
                </div>

                <div className="w-full bg-card border border-line rounded-[14px] p-4 flex justify-between text-left">
                  <div>
                    <div className="text-[12px] font-medium text-muted">Airtime</div>
                    <div className="text-[14px] font-medium text-fg mt-0.5">
                      {naira(ngn)} · {provider}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[12px] font-medium text-muted">You spend</div>
                    <div className="text-[14px] font-mono font-semibold text-accent mt-0.5">
                      {price(cost, coin)}
                    </div>
                  </div>
                </div>
              </div>
            </Card>
          )}

          {/* ── b4 · a paid order, as it stands ───────────────────────────── */}
          {(step === 'open' || step === 'over') && order && (
            <PaidOrder order={order} over={step === 'over'} doubt={doubt} silent={silent} tokenCopied={tokenCopied} onCopied={setTokenCopied} onAgain={buyAgain} onLeave={() => router.push('/dashboard')} />
          )}
        </div>

        {/* Right side information */}
        <div className="w-[400px] max-xl:w-full shrink-0 flex flex-col gap-5">
          <AccentCard tone="gold">
            <SectionLabel>Live on mainnet</SectionLabel>
            <p className="font-lora font-semibold text-[21px] leading-[1.45] mt-3 text-fg">
              Pay Nigerian bills straight from your crypto.
            </p>
            <p className="text-[13px] text-muted leading-[1.75] mt-3">
              You pay with your crypto at the rate that is shown, and the airtime goes to the phone
              number you type. Veil tells you how the order stands until it is over.
            </p>
            <div className="flex flex-col gap-2 mt-4 pt-4 border-t border-[rgba(253,218,36,0.15)] text-[12px] text-muted">
              <div className="flex items-center gap-2">
                <span className="text-accent font-bold">✓</span>
                <span>All major networks: MTN, Airtel, Glo, 9mobile</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-accent font-bold">✓</span>
                <span>Pay with USDC or XLM at transparent rates</span>
              </div>
            </div>
          </AccentCard>

          <Card>
            <SectionLabel tone="dim">Scheduled</SectionLabel>
            <p className="text-[13px] text-muted leading-[1.7] mt-3">
              Recurring bills will appear here once configured. Each run builds an unsigned
              transaction and waits for your passkey — nothing will ever be charged
              automatically.
            </p>
          </Card>
        </div>
      </div>
    </>
  )
}

/** One order that is paid, or may be: how it stands, and what is known of it. */
function PaidOrder({ order, over, doubt, silent, tokenCopied, onCopied, onAgain, onLeave }: {
  order: PersistedBillOrder
  over: boolean
  doubt: SentTrade | null
  silent: boolean
  tokenCopied: boolean
  onCopied: (copied: boolean) => void
  onAgain: () => void
  onLeave: () => void
}) {
  const code = order.asset.toUpperCase()
  const stand = purchaseStand(order.status)
  const told = over
    ? stand === 'done'
      ? { heading: 'The airtime is sent', words: `It is on ${order.identifier} now, or in a moment.`, meanwhile: null }
      : { heading: 'It came back', words: `No airtime came. Your ${code} was sent back to your spending account.`, meanwhile: null }
    : doubt
      ? {
          heading: stand === 'failed' ? 'The top-up failed' : 'Not known yet',
          words: stand === 'failed'
            ? 'Your payment was sent, and nobody has confirmed it yet, so Veil does not know if it left this wallet. It keeps asking.'
            : 'Your payment was sent, and nobody has confirmed it yet. Do not pay again: Veil keeps asking, and goes on by itself.',
          meanwhile: 'You can close this page. Veil asks again when you come back to it.',
        }
      : tell(stand, code)
  const hash = order.txHash ?? doubt?.hash
  return (
    <div data-testid={over ? 'airtime-over' : 'airtime-open'} className="flex flex-col gap-5">
      <Card>
        <div role="status">
          <h2 className="text-[22px] font-semibold text-fg mb-2">{told.heading}</h2>
          <p className="text-[14px] leading-relaxed text-muted">{told.words}</p>
          {silent && !over && (
            <p className="text-[13px] leading-relaxed text-muted mt-2">Veil cannot ask how it stands just now. It keeps trying.</p>
          )}
        </div>
        {told.meanwhile && <p className="text-[13px] leading-relaxed text-muted mt-3">{told.meanwhile}</p>}
      </Card>

      <Card>
        <div className="flex flex-col divide-y divide-line">
          <DetailRow label="Airtime" value={naira(order.amount)} />
          <DetailRow label="To" value={order.identifier} mono />
          <DetailRow label="Network" value={order.provider} />
          {order.amountCrypto ? <DetailRow label={doubt ? 'The payment' : 'You paid'} value={price(order.amountCrypto, order.asset)} mono /> : null}
          <DetailRow label="Reference" value={order.orderId} mono />
        </div>
        {hash && <p className="mt-3"><TxLink hash={hash} /></p>}
      </Card>

      {order.token && (
        <Card>
          <div className="flex justify-between items-center gap-4">
            <div>
              <div className="text-[12px] font-medium text-muted">Prepaid token</div>
              <div className="text-[18px] font-mono font-bold text-accent tracking-wide mt-1 select-all">{order.token}</div>
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(order.token!)
                onCopied(true)
                setTimeout(() => onCopied(false), 2500)
              }}
              className="px-3 py-1.5 rounded-[10px] bg-card hover:bg-field text-[12px] text-fg hover:text-white border border-line transition-colors cursor-pointer"
            >
              {tokenCopied ? 'Copied' : 'Copy Token'}
            </button>
          </div>
        </Card>
      )}

      <div className="flex flex-col gap-3">
        <PrimaryAction onClick={onLeave}>Back to dashboard</PrimaryAction>
        {!doubt && (
          <button type="button" onClick={onAgain} className="w-full text-center text-[13px] text-muted hover:text-fg py-2 transition-colors">
            Buy again
          </button>
        )}
      </div>
    </div>
  )
}

function DetailRow({
  label,
  value,
  mono = false,
}: {
  label: string
  value: string
  mono?: boolean
}) {
  return (
    <div className="flex justify-between items-center gap-4 py-3">
      <span className="text-[13px] text-muted shrink-0">{label}</span>
      <span className={`text-[14px] text-fg text-right break-all ${mono ? 'font-mono' : ''}`}>{value}</span>
    </div>
  )
}
