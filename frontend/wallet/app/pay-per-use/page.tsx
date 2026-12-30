'use client'

/**
 * Pay per use.
 *
 * Some web addresses answer "payment required" with a price (x402). This page
 * asks an address what it costs, shows the price, and pays it only if it is
 * inside the limit chosen here: lib/payPerUse.ts and lib/x402.ts. On testnet
 * a person can pay in USDC or in EURC.
 */
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'

import { Card, PageHeader, PrimaryAction, SectionLabel } from '@/components/ui/primitives'
import { TxLink } from '@/components/ui/Job'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { explorerTxUrl } from '@/lib/about'
import { unitsToUsdc } from '@/lib/assistantAllowance'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { EmptyTestWallet } from '@/components/defi/EmptyTestWallet'
import { TryTestnet } from '@/components/defi/TryTestnet'
import { useTestMoney } from '@/hooks/useTestMoney'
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
  type PaidEntry,
  type PayCurrency,
  type PriceCheck,
} from '@/lib/payPerUse'
import { UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { describeAnswer } from '@/lib/payPerUseAnswer'

// A quiet second button, for a step that is not the payment itself.
const quietButton =
  'px-4 py-2.5 rounded-pill text-[13px] border border-line text-fg hover:border-gold transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
const hint = 'text-[12px] leading-relaxed text-muted'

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

/** What the server says it was paid in. It names the transaction itself, so it becomes a link only when it can be one. */
function Paid({ by }: { by: string }) {
  if (!/^[0-9a-f]{64}$/i.test(by)) return by
  return (
    <a href={explorerTxUrl(by)} target="_blank" rel="noopener noreferrer" className="veil-inline">
      See it on Stellar’s ledger
    </a>
  )
}

type Notice = { text: string; ok: boolean; hash?: string } | null

/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(PayPerUsePage, <PageHeader title="Pay per use" />)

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
  const [notice, setNotice] = useState<Notice>(null)
  const [answer, setAnswer] = useState<string | null>(null)
  const [paid, setPaid] = useState<PaidEntry[]>([])
  const [held, setHeld] = useState<bigint | null | undefined>(undefined)
  const [copied, setCopied] = useState(false)

  const refreshHeld = useCallback(async (of: PayCurrency) => {
    try {
      setHeld(await spendingUnits(of))
    } catch {
      // Unknown, not zero.
      setHeld(undefined)
    }
  }, [])

  useEffect(() => {
    // Where it is not switched on there is only the way to testnet, which needs no wallet.
    if (!available) return
    const address = walletSession.getItem('invisible_wallet_address')
    if (!address) { router.replace('/lock'); return }
    setWallet(address)
    setLimit(loadLimit(walletLocal))
    setPaid(loadPaid(walletLocal, address))
    if (isTestnet) setUrl(`${window.location.origin}/api/x402/demo`)
    const chosen = loadCurrency(walletLocal, network.name)
    setCurrency(chosen)
    void refreshHeld(chosen)
  }, [router, available, isTestnet, network.name, refreshHeld])

  const testMoney = useTestMoney(isTestnet && wallet ? peekFeePayerAddress() : null, () => void refreshHeld(currency))

  const chooseCurrency = (c: PayCurrency) => {
    setCurrency(c)
    saveCurrency(walletLocal, c)
    setPrice(null)
    setHeld(undefined)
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
      const unknown = e instanceof UnconfirmedTransactionError && !e.tooLate
      if (unknown) setPrice(null)
      setNotice({ text: message(e), ok: false, hash: unknown ? e.hash : undefined })
    } finally {
      setBusy(null)
    }
  }

  const onCheck = () =>
    run('check', async () => {
      setAnswer(null)
      setPrice(null)
      setPrice(await checkPrice(url.trim(), limit, currency))
    })

  const onPay = () =>
    run('pay', async () => {
      if (!wallet) return
      setAnswer(null)
      await requirePasskey()
      const result = await payAndFetch(wallet, url.trim(), limit, currency)
      const entry = entryFor(url.trim(), result, Date.now())
      if (entry) setPaid(recordPaid(walletLocal, wallet, entry))
      // Paid or not is known from here on, whatever happens to the answer.
      setPrice(null)
      void refreshHeld(currency)
      const text = result.response ? await result.response.text().catch(() => null) : null
      if (text !== null) setAnswer(text.slice(0, 4000))
      if (!result.paid) {
        setNotice({ text: 'It did not ask for payment this time, so nothing was paid.', ok: true })
      } else if (entry?.confirmed) {
        setNotice({
          text: `Paid ${unitsToUsdc(BigInt(entry.amountUnits))} ${entry.currency ?? 'USDC'}.${text === null ? ' Its answer could not be read.' : ''}`,
          ok: true,
        })
      } else {
        setNotice({
          text: 'The payment was sent, but the server did not confirm it. Check the list below and your activity before paying again.',
          ok: false,
        })
      }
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

  const onCopyAddress = async () => {
    try {
      await navigator.clipboard.writeText(spendingAccountAddress())
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const shown = answer === null ? null : describeAnswer(answer)

  if (!available) {
    return (
      <>
        <PageHeader
          title="Pay per use"
          lead="Some web addresses ask for a small payment each time you use them. Veil shows you the price first, and pays it only inside a limit you choose. It runs on testnet only for now."
        />
        <TryTestnet />
      </>
    )
  }

  return (
    <>
      <PageHeader title="Pay per use" />

      <div className="mt-[26px] max-w-[560px] flex flex-col gap-5">
        <EmptyTestWallet money={testMoney} />
        <Card>
          <p className="text-[15px] font-semibold text-fg mb-2">Pay only for what you use</p>
          <p className="text-[13px] leading-relaxed text-muted">
            Some web addresses ask for a small payment each time you use them, instead of a subscription. Veil asks the
            address what it costs, shows you the price, and pays it only if it is inside the limit you choose below,
            in USDC{currencies.length > 1 ? ' or EURC' : ''}. It pays once per request and never more than the price shown.
          </p>
        </Card>

        {isTestnet && (
          <p className="text-[12px] text-up" role="status">
            You are on testnet. Everything here uses test USDC and test EURC, which have no value.
          </p>
        )}

        {notice && (
          <Card className={notice.ok ? 'border-[rgba(45,212,191,0.35)]' : 'border-[rgba(220,38,38,0.35)]'}>
            <p
              className={`text-[13px] leading-relaxed break-words ${notice.ok ? 'text-fg' : 'text-red-400'}`}
              role={notice.ok ? 'status' : 'alert'}
            >
              {notice.text}
              {notice.hash && <> <TxLink hash={notice.hash} /></>}
            </p>
          </Card>
        )}

        <Card>
          {currencies.length > 1 && (
            <>
              <SectionLabel>Pay in</SectionLabel>
              <div className="flex flex-wrap gap-2 mt-3 mb-5" role="radiogroup" aria-label="Pay in">
                {currencies.map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={currency === c}
                    onClick={() => chooseCurrency(c)}
                    className={`px-4 py-2 rounded-pill text-[13px] border transition-colors ${
                      currency === c
                        ? 'bg-gold text-near-black border-gold font-semibold'
                        : 'border-line text-muted hover:text-fg'
                    }`}
                  >
                    {c === 'USDC' ? 'USDC (dollars)' : 'EURC (euros)'}
                  </button>
                ))}
              </div>
            </>
          )}
          <SectionLabel>Your limit</SectionLabel>
          <p className="text-[13px] text-muted mt-2 mb-3">The most one request may cost</p>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="The most one request may cost">
            {LIMIT_CHOICES_USDC.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={limit === c}
                onClick={() => { setLimit(c); saveLimit(walletLocal, c); setPrice(null) }}
                className={`px-4 py-2 rounded-pill text-[13px] border transition-colors ${
                  limit === c
                    ? 'bg-gold text-near-black border-gold font-semibold'
                    : 'border-line text-muted hover:text-fg'
                }`}
              >
                {c} {currency}
              </button>
            ))}
          </div>

          <div className="flex justify-between gap-3 text-[13px] mt-5 pt-4 border-t border-line">
            <span className="text-muted">Spending account holds</span>
            <span className="text-fg">
              {held === undefined
                ? 'could not be read'
                : held === null
                  ? `no ${currency} yet`
                  : `${unitsToUsdc(held)} ${currency}`}
            </span>
          </div>
          {isTestnet && currency === 'USDC' && (
            <button type="button" className={`${quietButton} mt-4`} disabled={busy !== null || testMoney.empty} onClick={onTestUsdc}>
              {busy === 'faucet' ? 'Getting test USDC…' : 'Get 0.05 test USDC'}
            </button>
          )}
          {isTestnet && currency === 'EURC' && held === null && (
            <>
              <p className={`${hint} mt-4`}>
                First let your spending account hold EURC. This adds it to the account; it costs a little test XLM.
              </p>
              <button type="button" className={`${quietButton} mt-3`} disabled={busy !== null} onClick={onAllowEurc}>
                {busy === 'trustline' ? 'Adding EURC…' : 'Let my spending account hold EURC'}
              </button>
            </>
          )}
          {isTestnet && currency === 'EURC' && held !== null && held !== undefined && (
            <div className="mt-4">
              <p className={hint}>
                Test EURC comes from Circle’s faucet. Choose Stellar Testnet and EURC there, and paste your spending
                account’s address:
              </p>
              <p className="font-mono text-[11px] text-muted break-all mt-2">{spendingAccountAddress()}</p>
              <div className="flex flex-wrap gap-2 mt-3">
                <button type="button" className={quietButton} onClick={onCopyAddress}>
                  {copied ? 'Copied' : 'Copy the address'}
                </button>
                <a className={quietButton} href={CIRCLE_FAUCET_URL} target="_blank" rel="noopener noreferrer">
                  Open Circle’s faucet
                </a>
                <button type="button" className={quietButton} disabled={busy !== null} onClick={() => void refreshHeld('EURC')}>
                  Check again
                </button>
              </div>
            </div>
          )}
        </Card>

        <Card>
          <SectionLabel>An address to pay</SectionLabel>
          <input
            id="x402-url"
            aria-label="An address to pay"
            type="url"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="https://…"
            value={url}
            onChange={(e) => { setUrl(e.target.value); setPrice(null) }}
            className="w-full mt-3 bg-field border border-line rounded-[14px] px-4 py-3 text-fg text-[14px] outline-none focus:border-gold"
          />
          <button
            type="button"
            className={`${quietButton} mt-4`}
            disabled={busy !== null || !url.trim()}
            onClick={onCheck}
          >
            {busy === 'check' ? 'Asking…' : 'Check the price'}
          </button>

          {price?.kind === 'free' && (
            <p className={`${hint} mt-4`}>
              This address did not ask for payment (it answered {price.status}). There is nothing to pay.
            </p>
          )}

          {price?.kind === 'refused' && (
            <p className="text-[13px] leading-relaxed text-red-400 mt-4" role="alert">
              Veil will not pay this. {price.message}
            </p>
          )}

          {price?.kind === 'priced' && (
            <div className="mt-5 pt-4 border-t border-line">
              <div className="flex justify-between gap-3 text-[14px]">
                <span className="text-muted">It costs</span>
                <strong className="text-fg">{unitsToUsdc(BigInt(price.offer.amount))} {currency}</strong>
              </div>
              {price.description && <p className={`${hint} mt-2`}>{price.description}</p>}
              <p className={`${hint} mt-2 mb-4`}>
                Your approval is valid for about {price.offer.maxTimeoutSeconds} seconds and can only move this amount to
                this address.
              </p>
              <PrimaryAction disabled={busy !== null} onClick={onPay}>
                {busy === 'pay' ? 'Paying…' : `Pay ${unitsToUsdc(BigInt(price.offer.amount))} ${currency} and get it`}
              </PrimaryAction>
            </div>
          )}
        </Card>

        {shown && (
          <Card>
            <SectionLabel>What it sent back</SectionLabel>
            {shown.message ? (
              <p className="font-lora text-[19px] leading-snug text-fg mt-3">{shown.message}</p>
            ) : null}
            {shown.rows.length > 0 && (
              <div className="flex flex-col divide-y divide-line mt-3">
                {shown.rows.map((r) => (
                  <div key={r.label} className="flex justify-between gap-4 py-2 text-[13px]">
                    <span className="text-muted shrink-0">{r.label}</span>
                    <span className={`text-fg text-right break-all ${r.mono ? 'font-mono text-[12px]' : ''}`}>
                      {r.label === 'Transaction' ? <Paid by={r.value} /> : r.value}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {shown.raw !== null && (
              <details className="mt-3">
                <summary className="text-[12px] text-muted cursor-pointer">
                  {shown.message || shown.rows.length ? 'Show exactly what the server sent' : 'What the server sent'}
                </summary>
                <pre className="font-mono text-[12px] text-muted whitespace-pre-wrap break-all mt-2">{shown.raw || '(nothing)'}</pre>
              </details>
            )}
          </Card>
        )}

        <Card>
          <SectionLabel tone="dim">What you have paid</SectionLabel>
          {paid.length === 0 ? (
            <p className={`${hint} mt-3`}>Nothing yet.</p>
          ) : (
            <div className="flex flex-col divide-y divide-line mt-2">
              {paid.map((entry) => (
                <div key={`${entry.at}-${entry.transaction ?? entry.where}`} className="py-3">
                  <div className="flex justify-between gap-4 text-[13px]">
                    <span className="text-fg break-all">{entry.where}</span>
                    <strong className="text-fg shrink-0">
                      {unitsToUsdc(BigInt(entry.amountUnits))} {entry.currency ?? 'USDC'}
                    </strong>
                  </div>
                  <p className={`${hint} mt-1`}>
                    {when(entry.at)} · {entry.confirmed ? 'confirmed' : 'sent, not confirmed by the server'}
                  </p>
                  {entry.transaction && (
                    <p className="mt-1 text-[12px] text-muted break-all">
                      <Paid by={entry.transaction} />
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </>
  )
}
