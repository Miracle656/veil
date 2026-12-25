'use client'

/**
 * Receive: the address, to copy, show or share. That is the one block of
 * colour and it comes first. Asking for a set asset and amount is quieter and
 * after it, then the other ways money can come in, as plain rows.
 */
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Copy, Download, Share } from 'lucide-react'
import { Keypair } from '@stellar/stellar-sdk'
import { QRCodeCanvas } from 'qrcode.react'
import { createPaymentRequest, Sep7Error } from '@/lib/paymentRequest'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { CURRENCIES, hydrateCurrency, useCurrency, type CurrencyCode } from '@/lib/currency'
import { fetchPrice } from '@/lib/fetchPrice'
import { downloadBrandedQr } from '@/lib/downloadBrandedQr'
import { getAssetIssuer } from '@/lib/assets'
import { NETWORKS } from '@/lib/network'
import { keyMayBeLostText } from '@/lib/feePayer'
import { offeredChains } from '@/lib/cctpDeposit'
import { depositsAreOpen } from '@/lib/depositAddresses'
import { yieldIsOpen } from '@/lib/yield/open'
import { WholeAddress } from '@/components/ui/Job'
import { PageHeader, Pending, RowLink } from '@/components/ui/primitives'
import { useContractAddress } from '@/hooks/useContractAddress'
import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { useDeliveryInfo } from '@/components/defi/OpenChains'

/** Issued assets a payment request can ask for, when live on the active network. */
const REQUESTABLE_CODES = ['USDC', 'USDT0'] as const

const REQUEST_CHIPS: Record<CurrencyCode, number[]> = {
  USD: [5, 10, 25, 50],
  NGN: [2000, 5000, 10000, 20000],
  KES: [500, 1000, 2500, 5000],
  GHS: [50, 100, 250, 500],
  ZAR: [50, 100, 250, 500],
  GBP: [5, 10, 25, 50],
  EUR: [5, 10, 25, 50],
}

function shorten(address: string, head = 12, tail = 12): string {
  return address.length > head + tail + 1
    ? `${address.slice(0, head)}…${address.slice(-tail)}`
    : address
}

/** Names as a choice: "Base", "Base or Ethereum", "Base or 2 other chains". */
function inShort([first = '', ...others]: string[]): string {
  if (others.length === 0) return first
  return `${first} or ${others.length === 1 ? others[0] : `${others.length} other chains`}`
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

/** True for a moment after a copy, so that the button can say so. */
function useCopied(): [boolean, (value: string) => Promise<void>] {
  const [copied, setCopied] = useState(false)
  const copy = async (value: string) => {
    if (!(await copyText(value))) return
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }
  return [copied, copy]
}

interface PaymentAsk {
  /** What the QR holds, and what Copy and Share give when something is asked for. */
  uri: string
  /** What it asks for: "25 USDC", "USDC". Empty when it is the address alone. */
  asks: string
  issuer?: string
  error: string | null
}

/**
 * Built by the SDK, which validates every field: an issued asset cannot be
 * requested without its issuer, so the QR always names it (#791). An amount
 * the user is still typing (e.g. "1.") is dropped rather than encoded.
 */
function paymentAsk(address: string, code: string, issuer: string | undefined, amount: string | undefined, network: 'mainnet' | 'testnet' | null): PaymentAsk {
  const isNative = code === 'XLM'
  const asset = {
    ...(isNative ? {} : { assetCode: code, assetIssuer: issuer }),
    // A request that names no network is for mainnet, so one for test money says so.
    ...(network === 'testnet' ? { networkPassphrase: NETWORKS.testnet.networkPassphrase } : {}),
  }
  const said = (kept?: string) => (kept ? `${kept} ${code}` : isNative ? '' : code)
  try {
    const uri = createPaymentRequest({ destination: address, amount, ...asset }).qrValue
    return { uri, asks: said(amount), issuer, error: null }
  } catch (err) {
    if (!(err instanceof Sep7Error)) throw err
    const uri = createPaymentRequest({ destination: address, ...asset }).qrValue
    return { uri, asks: said(), issuer, error: amount ? 'Enter a valid amount' : err.message }
  }
}

/** The block the page is for: the QR, the whole address, and Copy. */
function SpendingAddress({ address, ask, mayBeLost }: { address: string; ask: PaymentAsk; mayBeLost: string | null }) {
  const [copied, copy] = useCopied()
  const [saving, setSaving] = useState(false)
  const qrRef = useRef<HTMLDivElement>(null)

  // A request for an issued asset is only meaningful with its issuer, so it is
  // shared as the full link; a bare address would let the payer pick any USDT0.
  const shareText = ask.asks || ask.error ? ask.uri : address

  const handleSaveQr = async () => {
    const canvas = qrRef.current?.querySelector('canvas')
    if (!canvas) return
    setSaving(true)
    try {
      await downloadBrandedQr({
        qrCanvas: canvas,
        filename: `veil-spending-${address.slice(0, 8)}.png`,
        address,
      })
    } finally {
      setSaving(false)
    }
  }

  const handleShare = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'My Veil Payment Request', text: shareText })
      } catch { /* user dismissed */ }
      return
    }
    await copy(shareText)
  }

  return (
    <div className="veil-recv__in">
      <div ref={qrRef} className="veil-recv__qr" role="img" aria-label="QR code of your spending address">
        <QRCodeCanvas
          value={ask.uri}
          size={240}
          bgColor="#ffffff"
          fgColor="#0F0F0F"
          // H, not M. The mark in the middle destroys the modules it covers,
          // and only the 30% recovery of level H reliably survives that. The
          // code gets denser, which is the trade being made on purpose.
          level="H"
          imageSettings={{
            // A square mark: qrcode.react draws whatever it is handed into a square box.
            src: '/veil-qr-mark.svg',
            height: 55,
            width: 55,
            // Clear the modules behind the mark rather than paint over them,
            // so a scanner reads an erasure it can correct instead of noise.
            excavate: true,
          }}
        />
      </div>

      <div className="veil-recv__words">
        <div>
          <h2 id="receive-address" className="veil-h2">Spending address</h2>
          <p className="veil-small">Use this for most senders and exchanges.</p>
        </div>
        {mayBeLost && <p className="veil-error">{mayBeLost}</p>}
        <WholeAddress value={address} />
        {ask.asks && (
          <div className="veil-recv__asks">
            <p>This QR asks for <strong>{ask.asks}</strong></p>
            {ask.issuer && <p className="veil-small">Issued by <span className="veil-mono">{ask.issuer}</span></p>}
          </div>
        )}
        <div className="veil-recv__go">
          <button type="button" className="btn-gold" onClick={() => copy(shareText)}>
            {copied ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
            <span aria-live="polite">{copied ? 'Copied' : shareText === address ? 'Copy address' : 'Copy request'}</span>
          </button>
          <button type="button" className="btn-ghost" onClick={handleShare}>
            <Share size={18} aria-hidden="true" /> Share
          </button>
          <button type="button" className="btn-ghost" onClick={handleSaveQr} disabled={saving}>
            <Download size={18} aria-hidden="true" /> {saving ? 'Saving…' : 'Save QR'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** The contract address, to copy with a press anywhere on its row. */
function ContractRow({ address }: { address: string }) {
  const [copied, copy] = useCopied()
  return (
    <button
      type="button"
      className="veil-row"
      onClick={() => copy(address)}
      aria-label={copied ? 'Contract address copied' : 'Copy contract address'}
    >
      <span className="veil-words">
        <strong>Contract address</strong>
        <small>
          {copied ? 'Copied' : <><span className="veil-mono">{shorten(address, 6, 6)}</span>, for Soroban wallets only</>}
        </small>
      </span>
      <span className="veil-recv__mark" aria-hidden="true">{copied ? <Check size={20} strokeWidth={1.75} /> : <Copy size={20} strokeWidth={1.75} />}</span>
    </button>
  )
}

export default function ReceivePage() {
  const router = useRouter()
  const [contractAddress, setContractAddress] = useState<string | null>(null)
  const [feePayerAddress, setFeePayerAddress] = useState<string | null>(null)
  const [assetCode, setAssetCode] = useState<string>('XLM')
  const [typed, setTyped] = useState<string>('')
  const [picked, setPicked] = useState<number | null>(null)
  // Undefined until it has been read, null when it could not be.
  const [xlmUsd, setXlmUsd] = useState<number | null | undefined>(undefined)
  const { code: currency, rate } = useCurrency()
  const contract = useContractAddress(contractAddress)

  // Only assets that exist on this network can be requested, and each one's
  // issuer comes from the verified registry — never typed, never inferred.
  // Until the browser has said which network it is, only USDC, which is on both.
  const networkName = useWalletNetwork()
  const requestable = networkName ? REQUESTABLE_CODES.filter((c) => getAssetIssuer(c, networkName)) : ['USDC']
  const isNative = assetCode === 'XLM'
  const issuer = isNative || !networkName ? undefined : getAssetIssuer(assetCode, networkName) ?? undefined
  // Bringing USDC in from another chain (docs/CCTP_DEPOSIT.md): always offered
  // on testnet, and on mainnet once Veil's server says it delivers there.
  const { info, unreachable } = useDeliveryInfo(networkName === 'mainnet' ? 'mainnet' : null)
  const comesFrom = networkName === 'testnet' ? 'Base Sepolia' : info ? inShort(offeredChains(info).map((c) => c.name)) : ''

  useEffect(() => {
    hydrateCurrency()
    void fetchPrice('XLM', null).then(setXlmUsd)
  }, [])

  useEffect(() => {
    const stored = walletSession.getItem('invisible_wallet_address')
    if (!stored) { router.replace('/lock'); return }
    setContractAddress(stored)

    const signerSecret = walletSession.getItem('veil_signer_secret')
      || walletLocal.getItem('veil_signer_secret')
    if (signerSecret) {
      try {
        setFeePayerAddress(Keypair.fromSecret(signerSecret).publicKey())
      } catch { /* malformed secret */ }
      return
    }
    const storedPub = walletLocal.getItem('veil_signer_public_key')
    if (storedPub) setFeePayerAddress(storedPub)
  }, [router])

  // An amount that was typed is used before one that was picked.
  const pickedXlm =
    isNative && picked !== null && xlmUsd != null && xlmUsd > 0 && rate > 0
      ? (picked / rate / xlmUsd).toFixed(7).replace(/\.?0+$/, '')
      : undefined
  const ask = feePayerAddress ? paymentAsk(feePayerAddress, assetCode, issuer, typed || pickedXlm, networkName) : null
  const noPrice = isNative && picked !== null && !typed && !pickedXlm

  return (
    <div className="veil-page veil-recv">
      <PageHeader title="Receive" />

      <div className="veil-recv__grid">
        <section data-area="address" className="on-sand" aria-labelledby="receive-address" aria-busy={!contractAddress}>
          {!contractAddress ? (
            <div className="veil-recv__in">
              <div className="veil-recv__qr" />
              <div className="veil-recv__words">
                <h2 id="receive-address" className="veil-h2">Spending address</h2>
                <Pending className="w-full" label="Loading" />
              </div>
            </div>
          ) : feePayerAddress && ask ? (
            <SpendingAddress address={feePayerAddress} ask={ask} mayBeLost={networkName === 'mainnet' ? keyMayBeLostText() : null} />
          ) : (
            <div className="veil-recv__none">
              <h2 id="receive-address" className="veil-h2">Spending address</h2>
              <p className="veil-text">
                It starts with G, and it is not in this browser yet. Press <strong className="text-fg">Set up fee-payer</strong> on
                Home and it appears here.
              </p>
              <Link href="/dashboard" className="veil-btn">Open Home</Link>
            </div>
          )}
        </section>

        <section data-area="ask" aria-labelledby="receive-ask">
          <h2 id="receive-ask" className="veil-h2">Ask for a set amount</h2>
          <p id="receive-ask-how" className="veil-small">
            {ask
              ? 'Optional. Choose an asset, an amount or both, and the QR, Copy and Share ask for exactly that. Left empty, the sender decides.'
              : 'Optional. It goes in your QR, so it needs your spending address first.'}
          </p>
          <div className="veil-recv__fields">
            <div>
              <label htmlFor="receive-asset" className="veil-label">Asset</label>
              <select
                id="receive-asset"
                className="input-field"
                value={assetCode}
                onChange={(e) => setAssetCode(e.target.value)}
              >
                <option value="XLM">XLM</option>
                {requestable.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="receive-amount" className="veil-label">Amount in {assetCode}</label>
              <input
                id="receive-amount"
                className="input-field"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                placeholder="Any"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                aria-describedby={ask?.error ? 'receive-ask-error' : 'receive-ask-how'}
                aria-invalid={ask?.error ? true : undefined}
              />
            </div>
          </div>
          {ask?.error && <p id="receive-ask-error" role="alert" className="veil-error">{ask.error}</p>}
          {ask && isNative && (
            <fieldset className="veil-recv__picks">
              <legend className="veil-small">Or XLM worth</legend>
              {REQUEST_CHIPS[currency].map((amount) => (
                <button
                  key={amount}
                  type="button"
                  className="veil-chip"
                  // A typed amount is the one asked for, so nothing here is.
                  disabled={typed !== ''}
                  aria-pressed={picked === amount && !typed}
                  onClick={() => setPicked((current) => (current === amount ? null : amount))}
                >
                  {CURRENCIES[currency].symbol}{amount.toLocaleString('en-US')}
                </button>
              ))}
            </fieldset>
          )}
          <p role="status" className="veil-small empty:hidden">
            {noPrice
              ? xlmUsd === undefined
                ? 'Reading the price of XLM…'
                : 'Veil has no price for XLM just now, so the QR asks for no amount. Type one in XLM instead.'
              : ask?.asks && <>The QR now asks for <strong className="text-fg">{ask.asks}</strong>.</>}
          </p>
        </section>

        <div data-area="more" className="veil-recv__more">
          {contractAddress && (contract.show ? (
            <ContractRow address={contractAddress} />
          ) : (
            // Its place while the address is not shown. Nothing to copy.
            <div className="veil-row" role="status">
              <span className="veil-words">
                <strong>Contract address</strong>
                <small>{contract.line}</small>
              </span>
            </div>
          ))}
          {contractAddress && networkName && depositsAreOpen(networkName) && (
            <RowLink
              href="/receive/addresses"
              name="Deposit addresses"
              text="An address for each customer or invoice, all paying this wallet, so you see which one was paid."
            />
          )}
          {contractAddress && comesFrom && (
            <RowLink
              href="/receive/other-chain"
              name="From another chain"
              text={`Bring USDC from ${comesFrom}. Circle moves it across and Veil pays the Stellar fee, so you need no XLM.`}
            />
          )}
          {contractAddress && unreachable && (
            <div className="veil-row" role="status">
              <span className="veil-words">
                <small>
                  Veil could not reach its server to ask whether USDC can come in from another chain. It will ask again.
                </small>
              </span>
            </div>
          )}
          {/* A pointer, not a promise: nothing deposits on its own, and idle USDC
              earns only once it is supplied from Earn. */}
          {contractAddress && (
            <RowLink
              href="/earn"
              name="Earn"
              text={
                yieldIsOpen()
                  ? 'Lend idle USDC through a Blend pool and earn interest. Take it back when you like, as far as the pool has it free.'
                  : 'New deposits are closed for now. If you have lent USDC, you can take it out there.'
              }
            />
          )}
        </div>
      </div>
    </div>
  )
}
