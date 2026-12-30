'use client'

/**
 * Pay per use.
 *
 * Some web addresses answer "payment required" with a price (x402). This page
 * asks an address what it costs, shows the price, and pays it only if it is
 * inside the limit chosen here: lib/payPerUse.ts and lib/x402.ts. On testnet
 * a person can pay in USDC or in EURC.
 *
 * The form's place holds one step after another: what to ask, what it costs,
 * the payment, and what came back. Beside it stand the four steps of a paid
 * request, each with what was really said, and what was paid before.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'

import { EmptyTestWallet } from '@/components/defi/EmptyTestWallet'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { Shout } from '@/components/defi/Shout'
import { TryTestnet } from '@/components/defi/TryTestnet'
import { Answer, LedgerLink } from '@/components/payPerUse/Answer'
import { RequestWay, type Asked } from '@/components/payPerUse/RequestWay'
import { Job, Stage, TxLink } from '@/components/ui/Job'
import { Pending } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { useTestMoney } from '@/hooks/useTestMoney'
import { unitsToUsdc } from '@/lib/assistantAllowance'
import { peekFeePayerAddress } from '@/lib/feePayer'
import { getNetwork } from '@/lib/network'
import { requirePasskey } from '@/lib/passkeyAuth'
import {
  CIRCLE_FAUCET_URL,
  LIMIT_CHOICES_USDC,
  allowTestEurc,
  checkPrice,
  currenciesFor,
  entryFor,
  getTestUsdc,
  limitUnits,
  loadCurrency,
  loadLimit,
  loadPaid,
  payAndFetch,
  payPerUseAvailable,
  recordPaid,
  saveCurrency,
  saveLimit,
  spendingAccountAddress,
  spendingUnits,
  whereOf,
  type PaidEntry,
  type PayCurrency,
  type PriceCheck,
} from '@/lib/payPerUse'
import { UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { X402Refused } from '@/lib/x402'

const DEMO_PATH = '/api/x402/demo'

// A blocked or failed request reaches the page as a bare TypeError. The wallet
// only lets its pages talk to a fixed list of hosts, so for an outside address
// that is the likely reason, and "Failed to fetch" tells a person nothing.
const message = (e: unknown) =>
  e instanceof TypeError
    ? 'Veil could not reach that address from this page. For now only Veil’s own demo address can be paid from here.'
    : e instanceof Error
      ? e.message
      : String(e)
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const sum = (units: string | bigint) => unitsToUsdc(BigInt(units))

/** What the spending account holds of the currency: units, null when it cannot hold it yet. */
type Held = bigint | null | 'reading' | 'unread'
/** What came of the button pressed last, beside the button. */
type Notice = { text: string; ok: boolean; hash?: string } | null
/** What came of a payment. Only `free` is certain to have cost nothing. */
type Outcome =
  | { is: 'paid' | 'unsure'; entry: PaidEntry; status?: number; answer: string | null }
  | { is: 'free'; status?: number; answer: string | null }
  | { is: 'unknown'; text: string; hash: string }

const Title = ({ coin = 'USDC', children }: { coin?: PayCurrency; children?: ReactNode }) => (
  <>
    <Shout lines={['Pay per', 'use *']} thing={coin} />
    <p className="veil-lead">
      Some web addresses charge a little each time, instead of a subscription. Veil shows you the price first, and
      never pays more than your limit.
    </p>
    {children}
  </>
)

/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(PayPerUsePage, <Job title={<Title />} step="wait">{null}</Job>)

function PayPerUsePage() {
  const router = useRouter()
  useInactivityLock()

  const network = getNetwork()
  const available = payPerUseAvailable(network.name, process.env.NEXT_PUBLIC_X402_MAINNET)
  const isTestnet = network.name !== 'mainnet'
  const currencies = currenciesFor(network.name)

  const [wallet, setWallet] = useState<string | null>(null)
  const [limit, setLimit] = useState<string>('0.01')
  const [currency, setCurrency] = useState<PayCurrency>('USDC')
  const [url, setUrl] = useState('')
  const [price, setPrice] = useState<PriceCheck | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [approved, setApproved] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [paid, setPaid] = useState<PaidEntry[]>([])
  const [held, setHeld] = useState<Held>('reading')
  const [copied, setCopied] = useState(false)

  // Two currencies can be read at once, and the one chosen last is shown.
  const lastRead = useRef(0)
  const refreshHeld = useCallback(async (of: PayCurrency) => {
    const read = ++lastRead.current
    // Unknown, not zero.
    const units = await spendingUnits(of).catch(() => 'unread' as const)
    if (read === lastRead.current) setHeld(units)
    return units
  }, [])

  useEffect(() => {
    // Where it is not switched on there is only the way to testnet, which needs no wallet.
    if (!available) return
    const address = walletSession.getItem('invisible_wallet_address')
    if (!address) { router.replace('/lock'); return }
    setWallet(address)
    setLimit(loadLimit(walletLocal))
    setPaid(loadPaid(walletLocal, address))
    if (isTestnet) setUrl(`${window.location.origin}${DEMO_PATH}`)
    const chosen = loadCurrency(walletLocal, network.name)
    setCurrency(chosen)
    void refreshHeld(chosen)
  }, [router, available, isTestnet, network.name, refreshHeld])

  const testMoney = useTestMoney(isTestnet && wallet ? peekFeePayerAddress() : null, () => void refreshHeld(currency))

  if (!available) {
    return (
      <Job title={<Title />} step="closed" side={<RequestWay asked={{}} />}>
        <Stage is="check" title="Try it first" go={<TryTestnet />}>
          <p className="veil-text">It runs on testnet only for now, where Veil has an address of its own to pay.</p>
        </Stage>
      </Job>
    )
  }

  const chooseCurrency = (c: PayCurrency) => {
    setCurrency(c)
    saveCurrency(walletLocal, c)
    setPrice(null)
    setNotice(null)
    setHeld('reading')
    setCopied(false)
    void refreshHeld(c)
  }

  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what)
    setNotice(null)
    try {
      await work()
    } catch (e) {
      // The draw from the allowance may have gone through, so the same payment is not offered again.
      if (e instanceof UnconfirmedTransactionError && !e.tooLate) {
        setPrice(null)
        setOutcome({ is: 'unknown', text: message(e), hash: e.hash })
      } else {
        setNotice({ text: message(e), ok: false })
        // It said what is missing, so the button that gets it has to be there.
        if (e instanceof X402Refused && e.code === 'no_funds') void refreshHeld(currency)
        // The price on the screen is no longer its price.
        if (e instanceof X402Refused && e.code === 'price_went_up') setPrice(null)
      }
    } finally {
      setBusy(null)
    }
  }

  const onCheck = () =>
    run('check', async () => {
      setPrice(null)
      setPrice(await checkPrice(url.trim(), limit, currency))
    })

  const onPay = () =>
    run('pay', async () => {
      if (!wallet || price?.kind !== 'priced') return
      setApproved(false)
      await requirePasskey()
      setApproved(true)
      const result = await payAndFetch(wallet, url.trim(), limit, currency, BigInt(price.offer.amount))
      const entry = entryFor(url.trim(), result, Date.now())
      if (entry) setPaid(recordPaid(walletLocal, wallet, entry))
      // Paid or not is known from here on, whatever happens to the answer.
      void refreshHeld(currency)
      const status = result.response?.status
      const text = result.response ? await result.response.text().catch(() => null) : null
      const answer = text === null ? null : text.slice(0, 4000)
      setPrice(null)
      setOutcome(entry ? { is: entry.confirmed ? 'paid' : 'unsure', entry, status, answer } : { is: 'free', status, answer })
    })

  const onTestUsdc = () =>
    run('faucet', async () => {
      const hash = await getTestUsdc()
      await refreshHeld('USDC')
      setNotice({ text: 'Added 0.05 test USDC to your spending account.', ok: true, hash })
    })

  const onAllowEurc = () =>
    run('trustline', async () => {
      const hash = await allowTestEurc()
      await refreshHeld('EURC')
      setNotice({
        text: hash ? 'Your spending account can now hold EURC.' : 'Your spending account can already hold EURC.',
        ok: true,
        hash: hash ?? undefined,
      })
    })

  const onLookForEurc = () =>
    run('look', async () => {
      const units = await refreshHeld('EURC')
      if (units === 'unread') setNotice({ text: 'Your balance could not be read. Try again.', ok: false })
      else if ((units ?? 0n) < needs) setNotice({ text: `There is ${sum(units ?? 0n)} EURC in your spending account so far.`, ok: true })
    })

  const onCopyAddress = async () => {
    try {
      await navigator.clipboard.writeText(spendingAccountAddress())
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const priced = price?.kind === 'priced' ? price : null
  const costs = priced && `${sum(priced.offer.amount)} ${currency}`
  const step = outcome ? outcome.is : busy === 'pay' ? 'pay' : priced ? 'check' : 'form'
  const again = () => { setOutcome(null); setNotice(null) }

  // What there is to spend, against what one request may cost: the price once it is known, and the limit until then.
  const known = typeof held === 'bigint' || held === null
  const needs = priced ? BigInt(priced.offer.amount) : limitUnits(limit) ?? 0n
  const short = isTestnet && known && (held ?? 0n) < needs

  const asked: Asked = outcome
    ? outcome.is === 'unknown'
      ? { where: whereOf(url) }
      : {
          where: whereOf(url),
          status: outcome.status,
          ...(outcome.is !== 'free' && {
            price: `${sum(outcome.entry.amountUnits)} ${outcome.entry.currency}`,
            paid: <>{sum(outcome.entry.amountUnits)} {outcome.entry.currency}{outcome.entry.transaction && <>. <LedgerLink hash={outcome.entry.transaction} /></>}</>,
          }),
        }
    : { where: busy === 'check' || price ? whereOf(url) : undefined, price: costs ?? undefined, status: price?.kind === 'free' ? price.status : undefined }

  const said = notice && (
    <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'veil-hint' : 'veil-error'}>
      {notice.text}
      {notice.hash && <> <LedgerLink hash={notice.hash} /></>}
    </p>
  )

  // How to get what is missing. Testnet only.
  const funds = short && currency === 'EURC' && (
    <div className="veil-form__part">
      {held === null ? (
        <p>First let your spending account hold EURC. This adds it to the account; it costs a little test XLM.</p>
      ) : (
        <>
          <p>
            Test EURC comes from Circle’s faucet. Choose Stellar Testnet and EURC there, and paste your spending
            account’s address:
          </p>
          <p className="veil-mono break-all">{spendingAccountAddress()}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="veil-chip" onClick={onCopyAddress}>{copied ? 'Copied' : 'Copy the address'}</button>
            <a className="veil-chip" href={CIRCLE_FAUCET_URL} target="_blank" rel="noopener noreferrer">Open Circle’s faucet</a>
          </div>
        </>
      )}
    </div>
  )
  const getFunds = !short ? null : currency === 'USDC' ? (
    <button type="button" className="btn-gold" disabled={busy !== null || testMoney.empty} onClick={onTestUsdc}>
      {busy === 'faucet' ? 'Getting test USDC…' : 'Get 0.05 test USDC'}
    </button>
  ) : held === null ? (
    <button type="button" className="btn-gold" disabled={busy !== null} onClick={onAllowEurc}>
      {busy === 'trustline' ? 'Adding EURC…' : 'Let my spending account hold EURC'}
    </button>
  ) : (
    <button type="button" className="btn-gold" disabled={busy !== null} onClick={onLookForEurc}>
      {busy === 'look' ? 'Looking…' : 'Look for it again'}
    </button>
  )

  const form = (
    <div className="veil-form on-sand">
      {/* Where the keyboard goes on the way back to the form. */}
      <h2 className="sr-only">What to ask for</h2>
      <div>
        <label htmlFor="x402-url" className="veil-label">Web address</label>
        <input
          id="x402-url"
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://…"
          value={url}
          readOnly={busy !== null}
          onChange={(e) => { setUrl(e.target.value); setPrice(null); setNotice(null) }}
          className="input-field"
        />
        {isTestnet && url.endsWith(DEMO_PATH) && (
          <p className="veil-hint">Veil’s own demo. It sells one answer for a tenth of a US cent.</p>
        )}
      </div>
      <div>
        <p className="veil-form__line">
          <span>Pay in</span>
          <span className="font-normal text-muted">
            {held === 'reading' ? <Pending /> : held === 'unread' ? 'Balance not read' : held === null ? `No ${currency} yet` : `${sum(held)} ${currency} to spend`}
          </span>
        </p>
        <div role="radiogroup" aria-label="Pay in" className="veil-seg veil-seg--wide">
          {currencies.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={currency === c} disabled={busy !== null} onClick={() => chooseCurrency(c)}>
              {c === 'USDC' ? 'USDC (dollars)' : 'EURC (euros)'}
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="veil-form__line">
          <span>The most one request may cost</span>
          <span className="font-normal text-muted">{currency}</span>
        </p>
        <div role="radiogroup" aria-label="The most one request may cost" className="veil-seg veil-seg--wide">
          {LIMIT_CHOICES_USDC.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={limit === c}
              disabled={busy !== null}
              onClick={() => { setLimit(c); saveLimit(walletLocal, c); setPrice(null); setNotice(null) }}
            >
              {c}
            </button>
          ))}
        </div>
      </div>
      {funds}
      {price?.kind === 'free' && (
        <p role="status" className="veil-text">
          This address did not ask for payment (it answered {price.status}). There is nothing to pay.
        </p>
      )}
      {price?.kind === 'refused' && <p role="alert" className="veil-error">Veil will not pay this. {price.message}</p>}
      {said}
      <div className="veil-form__go">
        {getFunds}
        <button type="button" className={getFunds ? 'btn-ghost' : 'btn-gold'} disabled={busy !== null || !url.trim()} onClick={onCheck}>
          {busy === 'check' ? 'Asking…' : 'Check the price'}
        </button>
      </div>
    </div>
  )

  const check = priced && (
    <Stage
      is="check"
      title="It costs"
      amount={sum(priced.offer.amount)}
      unit={currency}
      go={
        <>
          {getFunds}
          <button type="button" className={getFunds ? 'btn-ghost' : 'btn-gold'} disabled={busy !== null || short} onClick={onPay}>
            Pay {costs} and get it
          </button>
          <button type="button" className="btn-ghost" disabled={busy !== null} onClick={() => { setPrice(null); setNotice(null) }}>
            Back
          </button>
        </>
      }
    >
      <p className="veil-text">
        Your approval is valid for about {priced.offer.maxTimeoutSeconds} seconds and can only move this amount to this address.
      </p>
      <dl className="veil-rows">
        <div><dt>Web address</dt><dd>{whereOf(url)}</dd></div>
        <div><dt>Your limit</dt><dd>{limit} {currency}</dd></div>
        <div><dt>To spend</dt><dd>{held === 'reading' ? <Pending /> : held === 'unread' ? 'Not read' : held === null ? `No ${currency} yet` : `${sum(held)} ${currency}`}</dd></div>
      </dl>
      {priced.description && <p className="veil-hint">It says: “{priced.description}”</p>}
      {funds}
      {said}
    </Stage>
  )

  const wait = (
    <Stage is="wait" title={approved ? 'Paying' : 'Waiting for your passkey'} amount={priced ? sum(priced.offer.amount) : undefined} unit={currency}>
      <p className="veil-text">
        {approved ? 'The payment goes with the request. The answer comes once it is on Stellar’s ledger.' : 'Approve it, and Veil pays and asks again.'}
      </p>
    </Stage>
  )

  const onceMore = (words: string) => <button type="button" className="btn-gold" onClick={again}>{words}</button>
  const came = outcome && (
    outcome.is === 'unknown' ? (
      <Stage is="check" title="Not known yet" go={onceMore('Back')}>
        <p role="alert" className="veil-text">{outcome.text}</p>
        <p><TxLink hash={outcome.hash} /></p>
      </Stage>
    ) : outcome.is === 'free' ? (
      <Stage is="check" title="Nothing to pay" go={onceMore('Ask for something else')}>
        <p role="status" className="veil-text">It did not ask for payment this time, so nothing was paid.</p>
        {outcome.answer !== null && <Answer text={outcome.answer} />}
      </Stage>
    ) : outcome.is === 'unsure' ? (
      <Stage is="check" title={outcome.status === 402 ? 'It did not take the payment' : 'Sent, not confirmed'} go={onceMore('Back')}>
        <p role="alert" className="veil-text">
          {outcome.status === 402
            ? 'The payment was sent, and the server says it did not accept it.'
            : 'The payment was sent, but the server did not confirm it.'}{' '}
          Look at what you have paid, and at your activity, before paying again.
        </p>
        {outcome.answer !== null && <Answer text={outcome.answer} />}
      </Stage>
    ) : (
      <Stage is="done" title={outcome.answer === null ? 'Paid' : 'It answered'} go={onceMore('Ask for another')}>
        <p role="status" className="veil-text">
          Paid {sum(outcome.entry.amountUnits)} {outcome.entry.currency ?? 'USDC'}.{outcome.answer === null && ' Its answer could not be read.'}
        </p>
        {outcome.answer !== null && <Answer text={outcome.answer} />}
      </Stage>
    )
  )

  return (
    <>
      <EmptyTestWallet money={testMoney} />
      <Job
        step={step}
        title={
          <Title coin={currency}>
            {isTestnet && (
              <ul className="veil-facts">
                <li>On testnet</li>
                <li>Test money, no value</li>
              </ul>
            )}
          </Title>
        }
        side={
          <>
            <RequestWay asked={asked} now={busy === 'check' ? 0 : busy === 'pay' ? 2 : undefined} />
            {paid.length > 0 && (
              <section aria-labelledby="paid-before">
                <h2 id="paid-before" className="veil-h3">What you have paid</h2>
                <div className="veil-list mt-2">
                  {paid.map((entry) => (
                    <div key={`${entry.at}-${entry.transaction ?? entry.where}`} className="veil-row">
                      <div className="veil-words">
                        <strong>{entry.where}</strong>
                        <small>
                          {when(entry.at)}, {entry.confirmed ? 'confirmed' : 'sent, not confirmed by the server'}
                          {entry.transaction && <>. <LedgerLink hash={entry.transaction} /></>}
                        </small>
                      </div>
                      <span className="veil-row__end font-semibold text-fg">{sum(entry.amountUnits)} {entry.currency ?? 'USDC'}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        }
      >
        {came || (step === 'pay' ? wait : check || form)}
      </Job>
    </>
  )
}
