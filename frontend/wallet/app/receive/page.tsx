'use client'

import { PageHeader } from '@/components/ui/primitives'
import Link from 'next/link'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'
import { QRCodeCanvas } from 'qrcode.react'
import { createPaymentRequest, Sep7Error } from '@/lib/paymentRequest'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { CURRENCIES, hydrateCurrency, useCurrency, type CurrencyCode } from '@/lib/currency'
import { fetchPrice } from '@/lib/fetchPrice'
import { downloadBrandedQr } from '@/lib/downloadBrandedQr'
import { getAssetIssuer } from '@/lib/assets'
import { offeredChains } from '@/lib/cctpDeposit'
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

function CopyIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" stroke="currentColor" strokeWidth="2"/>
      <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" stroke="currentColor" strokeWidth="2"/>
    </svg>
  )
}

function DownloadIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  )
}

function ShareIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 12v8a2 2 0 002 2h12a2 2 0 002-2v-8M16 6l-4-4-4 4M12 2v13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  )
}

function HexagonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 2l8 4.5v11L12 22l-8-4.5v-11L12 2z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round"/>
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  )
}

function Tile({
  label,
  onClick,
  disabled,
  icon,
  primary,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  icon: ReactNode
  primary?: boolean
}) {
  return (
    <button
      type="button"
      className={primary ? 'vw-recv-tile vw-recv-tile--gold' : 'vw-recv-tile'}
      onClick={onClick}
      disabled={disabled}
    >
      <span className="vw-recv-tile__face vw-recv-swap" key={label}>
        {icon}
        {label}
      </span>
    </button>
  )
}

interface SpendingCardProps {
  address: string
  assetCode?: string
  assetIssuer?: string
  amount?: string
}

function SpendingCard({ address, assetCode, assetIssuer, amount }: SpendingCardProps) {
  const [copied, setCopied] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [xlmUsd, setXlmUsd] = useState<number | null>(null)
  const [requestFiat, setRequestFiat] = useState<number | null>(null)
  const qrRef = useRef<HTMLDivElement>(null)
  const { code, rate } = useCurrency()
  const chips = REQUEST_CHIPS[code]
  const symbol = CURRENCIES[code].symbol

  useEffect(() => {
    hydrateCurrency()
    void fetchPrice('XLM', null).then(setXlmUsd)
  }, [])

  const isNative = !assetCode || assetCode.toUpperCase() === 'XLM'
  const xlmAmount =
    isNative && requestFiat != null && xlmUsd != null && xlmUsd > 0 && rate > 0
      ? (requestFiat / rate / xlmUsd).toFixed(7).replace(/\.?0+$/, '')
      : undefined

  const finalAmount = (isNative ? (amount || xlmAmount) : amount) || undefined

  // Built by the SDK, which validates every field: an issued asset cannot be
  // requested without its issuer, so the QR always names it (#791). An amount
  // the user is still typing (e.g. "1.") is dropped rather than encoded.
  let payUri: string
  let amountError: string | null = null
  const assetFields = isNative ? {} : { assetCode, assetIssuer }
  try {
    payUri = createPaymentRequest({ destination: address, amount: finalAmount, ...assetFields }).qrValue
  } catch (err) {
    if (!(err instanceof Sep7Error)) throw err
    amountError = finalAmount ? 'Enter a valid amount' : err.message
    payUri = createPaymentRequest({ destination: address, ...assetFields }).qrValue
  }

  // A request for an issued asset is only meaningful with its issuer, so it is
  // shared as the full link; a bare address would let the payer pick any USDT0.
  const shareText = (finalAmount || !isNative) ? payUri : address

  const handleCopy = async () => {
    if (!(await copyText(shareText))) return
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  const handleSaveQr = async () => {
    if (!qrRef.current) return
    const canvas = qrRef.current.querySelector('canvas')
    if (!canvas) return
    setDownloading(true)
    try {
      await downloadBrandedQr({
        qrCanvas: canvas,
        filename: `veil-spending-${address.slice(0, 8)}.png`,
        address,
      })
    } finally {
      setDownloading(false)
    }
  }

  const handleShare = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'My Veil Payment Request', text: shareText })
      } catch { /* user dismissed */ }
      return
    }
    await handleCopy()
  }

  return (
    <div className="vw-spendcard">
      <p className="vw-spendcard__label">Spending address</p>
      <p className="vw-spendcard__sub">Use this for most senders &amp; exchanges</p>

      {isNative && (
        <div className="vw-more" style={{ marginTop: 14, justifyContent: 'center' }}>
          {chips.map((amt) => (
            <button
              key={amt}
              type="button"
              className={requestFiat === amt ? 'vw-chip vw-chip--active' : 'vw-chip'}
              onClick={() => setRequestFiat((current) => current === amt ? null : amt)}
            >
              {symbol}{amt.toLocaleString('en-US')}
            </button>
          ))}
        </div>
      )}
      {xlmAmount && (
        <p className="vw-spendcard__sub" style={{ marginTop: 8 }}>
          QR asks for {xlmAmount} XLM
        </p>
      )}

      <div ref={qrRef} className="vw-qrframe">
        <QRCodeCanvas
          value={payUri}
          size={200}
          bgColor="#ffffff"
          fgColor="#0F0F0F"
          // H, not M. The mark in the middle destroys the modules it covers,
          // and only the 30% recovery of level H reliably survives that. The
          // code gets denser, which is the trade being made on purpose.
          level="H"
          imageSettings={{
            // A square mark. The old `/veil-logo.svg` was the 160x48 wordmark
            // lockup, and qrcode.react draws whatever it is handed into a
            // square box: it arrived as a 10px-tall pale-gold smear, which is
            // why the QR looked like it had no mark at all.
            src: '/veil-qr-mark.svg',
            height: 46,
            width: 46,
            // Clear the modules behind the mark rather than paint over them,
            // so a scanner reads an erasure it can correct instead of noise.
            excavate: true,
          }}
        />
      </div>

      <p className="vw-spendcard__addr">{address}</p>
      {!isNative && assetIssuer && (
        <p className="vw-spendcard__sub" style={{ marginTop: 6, wordBreak: 'break-all' }}>
          QR asks for {finalAmount && !amountError ? `${finalAmount} ` : ''}{assetCode} issued by {assetIssuer}
        </p>
      )}
      {amountError && (
        <p className="vw-spendcard__sub" role="alert" style={{ marginTop: 6, color: 'var(--up)' }}>
          {amountError}
        </p>
      )}

      <div className="vw-recv-tiles">
        <Tile primary label={copied ? 'Copied' : 'Copy'} onClick={handleCopy} icon={copied ? <CheckIcon /> : <CopyIcon />} />
        <Tile label={downloading ? 'Saving…' : 'Save QR'} onClick={handleSaveQr} disabled={downloading} icon={<DownloadIcon />} />
        <Tile label="Share" onClick={handleShare} icon={<ShareIcon />} />
      </div>
    </div>
  )
}

function ContractRow({ address }: { address: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    if (!(await copyText(address))) return
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  return (
    <button
      type="button"
      className="vw-contract-row"
      onClick={handleCopy}
      aria-label={copied ? 'Contract address copied' : 'Copy contract address'}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        <span className="vw-contract-row__badge"><HexagonIcon /></span>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: 'block', fontSize: 14, fontWeight: 600 }}>Contract address</span>
          <span className="vw-meta" style={{ display: 'block', marginTop: 1 }}>
            {copied ? 'Copied' : `${shorten(address, 6, 6)} · Soroban wallets only`}
          </span>
        </span>
      </span>
      <span className="vw-contract-row__copy" aria-hidden="true">
        <span className="vw-recv-swap" key={copied ? 'copied' : 'copy'}>
          {copied ? <CheckIcon /> : <CopyIcon />}
        </span>
      </span>
    </button>
  )
}

/** The contract row's place while its address is not shown. Nothing to copy. */
function ContractRowLater({ line }: { line: string }) {
  return (
    <div className="vw-contract-row vw-contract-row--later" role="status">
      <span style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        <span className="vw-contract-row__badge"><HexagonIcon /></span>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: 'block', fontSize: 14, fontWeight: 600 }}>Contract address</span>
          <span className="vw-recv-auto__body" style={{ display: 'block', marginTop: 1 }}>{line}</span>
        </span>
      </span>
    </div>
  )
}

export default function ReceivePage() {
  const router = useRouter()
  const [contractAddress, setContractAddress] = useState<string | null>(null)
  const [feePayerAddress, setFeePayerAddress] = useState<string | null>(null)
  const [selectedAssetCode, setSelectedAssetCode] = useState<string>('XLM')
  const [requestedAmount, setRequestedAmount] = useState<string>('')
  const contract = useContractAddress(contractAddress)

  // Only assets that exist on this network can be requested, and each one's
  // issuer comes from the verified registry — never typed, never inferred.
  // Until the browser has said which network it is, only USDC, which is on both.
  const networkName = useWalletNetwork()
  const requestable = networkName ? REQUESTABLE_CODES.filter((c) => getAssetIssuer(c, networkName)) : ['USDC']
  const selectedIssuer =
    selectedAssetCode === 'XLM' || !networkName ? undefined : getAssetIssuer(selectedAssetCode, networkName) ?? undefined
  // Bringing USDC in from another chain (docs/CCTP_DEPOSIT.md): always offered
  // on testnet, and on mainnet once Veil's server says it delivers there.
  const { info, unreachable } = useDeliveryInfo(networkName === 'mainnet' ? 'mainnet' : null)
  const comesFrom = networkName === 'testnet' ? 'Base Sepolia' : info ? inShort(offeredChains(info).map((c) => c.name)) : ''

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

  const ready = !!contractAddress

  return (
    <div className="wallet-shell">
      <header className="wallet-nav">
        <button
          onClick={() => router.back()}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--fg)', display: 'flex', alignItems: 'center', gap: '0.375rem', fontSize: '0.875rem' }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <path d="M19 12H5M12 19l-7-7 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Back
        </button>
        <span style={{
          fontFamily: 'Anton, Impact, sans-serif',
          fontSize: '1.25rem', letterSpacing: '0.08em',
          color: 'var(--accent)', userSelect: 'none',
        }}>
          VEIL
        </span>
      </header>

      <main className="wallet-main" style={{ paddingTop: '3rem', paddingBottom: '3rem' }}>
        <div style={{ marginBottom: '2rem' }}>
          <PageHeader title="Receive" />
          <p style={{ fontSize: '0.875rem', color: 'var(--muted)', marginTop: '0.5rem' }}>
            Share the spending address with most senders. The contract address is for Soroban wallets only.
          </p>
        </div>

        {/* Asset Request Controls */}
        <div className="card" style={{ marginBottom: '2rem' }}>
          <label style={{ fontSize: '0.8125rem', color: 'var(--muted)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
            Request an asset and amount (optional)
          </label>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <select
              value={selectedAssetCode}
              onChange={e => setSelectedAssetCode(e.target.value)}
              className="input-field"
              style={{ flex: 1, minWidth: 140, fontFamily: 'Inconsolata, monospace', color: 'var(--fg)', background: 'var(--card)' }}
            >
              <option value="XLM">XLM</option>
              {requestable.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <input
              type="number"
              placeholder="Amount"
              value={requestedAmount}
              onChange={e => setRequestedAmount(e.target.value)}
              className="input-field mono"
              style={{ flex: 1, minWidth: 140 }}
              min="0"
              step="any"
            />
          </div>
        </div>

        {!ready ? (
          <div className="spinner spinner-light" style={{ width: '2rem', height: '2rem', margin: '4rem auto' }} />
        ) : (
          // Two columns, as the design draws it: the address people scan on the
          // left, and everything that is about the address, rather than the
          // address itself, on the right. Stacked, the contract row sat far
          // enough below the QR to read as a second, competing address.
          <div className="vw-recv-row">
            <div className="vw-recv-main">
              {feePayerAddress ? (
                <SpendingCard
                  address={feePayerAddress}
                  assetCode={selectedAssetCode}
                  assetIssuer={selectedIssuer}
                  amount={requestedAmount}
                />
              ) : (
                <div className="vw-spendcard" style={{ alignItems: 'flex-start' }}>
                  <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                    Your spending address (G…) will appear here after you tap <strong style={{ color: 'var(--fg)' }}>Fund wallet</strong> on the dashboard.
                  </p>
                </div>
              )}
            </div>

            <div className="vw-recv-side">
              {contractAddress && (contract.show
                ? <ContractRow address={contractAddress} />
                : <ContractRowLater line={contract.line} />)}

              {comesFrom && (
                <Link
                  href="/receive/other-chain"
                  className="vw-recv-auto"
                  style={{ background: 'var(--card)', borderColor: 'var(--line)', textDecoration: 'none' }}
                >
                  <p className="vw-label" style={{ color: 'var(--accent)' }}>From another chain</p>
                  <p className="vw-recv-auto__head">
                    Bring USDC from {comesFrom}.
                  </p>
                  <p className="vw-recv-auto__body">
                    Circle moves it across and Veil pays the Stellar fee, so you need no XLM.
                  </p>
                </Link>
              )}
              {unreachable && (
                <p className="vw-recv-auto__body" role="status">
                  Veil could not reach its server to ask whether USDC can come in from another chain. It will ask again.
                </p>
              )}

              {/* A pointer, not a promise. This used to say incoming funds start
                  earning immediately, but nothing deposits on its own — idle USDC
                  earns only once it is supplied from Earn. */}
              <div className="vw-recv-auto">
                <p className="vw-label" style={{ color: 'var(--up)' }}>Earn</p>
                <p className="vw-recv-auto__head">Put idle USDC to work.</p>
                <p className="vw-recv-auto__body">
                  Supply USDC to a Blend lending pool from Earn. Nothing is locked up, and you
                  withdraw whenever you like.
                </p>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
