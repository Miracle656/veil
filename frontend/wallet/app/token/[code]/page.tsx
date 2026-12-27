'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter, useParams, useSearchParams } from 'next/navigation'
import { ArrowDownLeft, ArrowDownUp, ArrowLeft, ArrowUpRight, RefreshCw } from 'lucide-react'
import { Horizon, Keypair } from '@stellar/stellar-sdk'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { TxDetailSheet, type TxRecord } from '@/components/TxDetailSheet'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { useWalletSetup } from '@/hooks/useWalletSetup'
import { depositRows, withDeposits } from '@/lib/depositActivity'
import { asDepositAsset } from '@/lib/depositToPay'
import { onlyUsedElsewhere } from '@/lib/depositKind'
import { readContractAssetBalances, readContractXlm } from '@/lib/contractAssets'
import { withClosed } from '@/lib/closedAccounts'
import { exchangeFees, givenFor } from '@/lib/exchangeFee'
import { getNetwork, getNetworkName } from '@/lib/network'
import { Amount, PendingRows, Row, TokenIcon } from '@/components/ui/primitives'
import { shortIssuer } from '@/components/AssetMenu'
import { getRegisteredAsset } from '@/lib/assets'
import { explorerAddressUrl } from '@/lib/about'
import { formatFiat, useCurrency } from '@/lib/currency'
import { fetchPrice, usdValue } from '@/lib/fetchPrice'
import { formatTokenAmount, formatTxAmount } from '@/lib/formatTxAmount'
import { wholeOnes } from '@/lib/walletHistory'

const Server = Horizon.Server
const network = getNetwork()

type Filter = 'all' | 'received' | 'sent'

/** How many payments Horizon is asked for. */
const HISTORY_LIMIT = 50

/** One entry in this asset's history: the record, and which way this asset moved. */
interface Movement {
  tx: TxRecord
  dir: 'in' | 'out'
  amount: string
}

type HorizonOp = {
  id: string; type: string
  from?: string; to?: string; to_muxed?: string; funder?: string; account?: string; into?: string
  amount?: string; starting_balance?: string
  asset_type?: string; asset_code?: string; asset_issuer?: string
  source_amount?: string; source_asset_type?: string; source_asset_code?: string; source_asset_issuer?: string
  created_at: string; transaction_hash: string
}

/** Today shows a time; anything older shows a date. Timestamps are seconds. */
function formatWhen(seconds: number): string {
  const d = new Date(seconds * 1000)
  if (!Number.isFinite(d.getTime())) return ''
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-6)}` : address
}

/** What of XLM (null) or of `asset` is in the wallet's own address. Null when it could not be read. */
async function heldInWallet(wallet: string, asset: { code: string; issuer: string | null } | null): Promise<string | null> {
  if (!wallet) return '0'
  if (!asset) return (await readContractXlm(wallet))?.toFixed(7) ?? null
  const { code, issuer } = asset
  if (!issuer) return '0'
  const held = await readContractAssetBalances(wallet, [{ code, issuer, balance: '0' }], { strict: true }).catch(() => null)
  return held && (held.find((a) => a.code === code && a.issuer === issuer)?.balance ?? '0')
}

// ── Token Page ────────────────────────────────────────────────────────────────
export default function TokenPage() {
  const router       = useRouter()
  const params       = useParams()
  const searchParams = useSearchParams()
  useInactivityLock()
  const { code: currencyCode, rate: fxRate } = useCurrency()

  const code   = (params.code as string).toUpperCase()
  const issuer = searchParams.get('issuer') ?? null
  // Native XLM has no issuer. An issued asset that calls itself XLM is not it.
  const isNative = code === 'XLM' && !issuer
  // The registry entry only when the issuer is the registered one, so an asset
  // that copies a code never borrows that token's name or logo.
  const registered = getRegisteredAsset(code, issuer)
  const verified   = registered !== null
  const name       = registered?.name ?? code

  const [balance,         setBalance]         = useState<string | null>(null)
  const [contractBalance, setContractBalance] = useState<string | null>(null)
  const [feePayerBalance, setFeePayerBalance] = useState<string | null>(null)
  const [history,    setHistory]    = useState<Movement[]>([])
  const [selectedTx, setSelectedTx] = useState<TxRecord | null>(null)
  const [loading,    setLoading]    = useState(true)
  const [price,      setPrice]      = useState<number | null>(null)
  const [filter,     setFilter]     = useState<Filter>('all')
  /** The wallet, once something of this asset was found in its own address: who can move that is read then. */
  const [holder,     setHolder]     = useState<string | null>(null)
  const setup = useWalletSetup(holder)

  const fetchData = useCallback(async () => {
    const signerSecret = walletSession.getItem('veil_signer_secret')
      ?? walletLocal.getItem('veil_signer_secret')

    // Derive public key — prefer from secret, fall back to stored public key.
    // Never redirect to /lock here; missing secret just means read-only mode.
    let signerPublicKey: string
    if (signerSecret) {
      signerPublicKey = Keypair.fromSecret(signerSecret).publicKey()
    } else {
      const storedPubKey = walletLocal.getItem('veil_signer_public_key')
      if (!storedPubKey) { router.replace('/dashboard'); return }
      signerPublicKey = storedPubKey
    }
    const walletAddress   = walletSession.getItem('invisible_wallet_address') ?? ''
    const horizonServer   = new Server(network.horizonUrl)

    setLoading(true)
    try {
      // ── Balance ────────────────────────────────────────────────────────────
      // In the spending account (G…) and in the wallet's own address (C…). One that did not answer stays null: it is not nothing.
      const [spending, own] = await Promise.all([
        horizonServer.loadAccount(signerPublicKey).then(
          ({ balances }) => (balances as Array<{ asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }>).find((b) =>
            isNative ? b.asset_type === 'native' : b.asset_code === code && (!issuer || b.asset_issuer === issuer))?.balance ?? '0',
          // No account there yet: it holds nothing.
          (error: { response?: { status?: number } }) => (error?.response?.status === 404 ? '0' : null),
        ),
        heldInWallet(walletAddress, isNative ? null : { code, issuer }),
      ])
      setFeePayerBalance(spending)
      setContractBalance(own)
      setHolder(Number(own) > 0 ? walletAddress : null)
      setBalance(spending === null && own === null ? null : (Number(spending) + Number(own)).toFixed(7))

      // ── History of this asset ──────────────────────────────────────────────
      // This asset exactly: native by type, an issued one by code AND issuer,
      // so a look-alike's payments never show on the real asset's page.
      const isThis = (type?: string, assetCode?: string, assetIssuer?: string) =>
        isNative
          ? type === 'native'
          : type !== 'native' && assetCode === code && (!issuer || assetIssuer === issuer)
      const codeOf = (type?: string, assetCode?: string) => (type === 'native' ? 'XLM' : (assetCode ?? ''))
      const when = (createdAt: string) => Math.floor(new Date(createdAt).getTime() / 1000)

      const payments = await horizonServer.payments().forAccount(signerPublicKey).limit(HISTORY_LIMIT).order('desc').call()
      const operations = await withClosed(getNetworkName(), signerPublicKey, wholeOnes(payments.records as unknown as HorizonOp[], HISTORY_LIMIT))
      // What the exchange took of a swap is told with the swap.
      const fees = exchangeFees([...operations].reverse(), new Set([signerPublicKey]))
      const inTheirSwap = new Set(fees.values())
      const moves: Movement[] = []
      for (const p of operations) {
        if (inTheirSwap.has(p)) continue
        if (p.type === 'create_account') {
          if (!isNative) continue
          const amount = p.starting_balance ?? '0'
          moves.push({
            tx: { id: p.id, type: 'received', amount, asset: 'XLM', counterparty: p.funder ?? 'Friendbot', timestamp: when(p.created_at), hash: p.transaction_hash },
            dir: 'in',
            amount,
          })
        } else if (p.type === 'account_merge') {
          if (!isNative || p.into !== signerPublicKey || !p.amount) continue
          moves.push({
            tx: { id: p.id, type: 'received', amount: p.amount, asset: 'XLM', counterparty: p.account ?? '', timestamp: when(p.created_at), hash: p.transaction_hash },
            dir: 'in',
            amount: p.amount,
          })
        } else if (p.type === 'payment') {
          if (!isThis(p.asset_type, p.asset_code, p.asset_issuer)) continue
          // To oneself, nothing went out: the row says so, as it does on Home.
          const toSelf = p.from === signerPublicKey && p.to === signerPublicKey
          const sent = p.from === signerPublicKey && !toSelf
          const amount = p.amount ?? '0'
          moves.push({
            tx: {
              ...(toSelf && { toSelf }),
              id: p.id, type: sent ? 'sent' : 'received', amount, asset: codeOf(p.asset_type, p.asset_code),
              counterparty: sent ? (p.to_muxed ?? p.to ?? '') : (p.from ?? ''), timestamp: when(p.created_at), hash: p.transaction_hash,
            },
            dir: sent ? 'out' : 'in',
            amount,
          })
        } else if (p.type.startsWith('path_payment')) {
          const srcIsThis = isThis(p.source_asset_type, p.source_asset_code, p.source_asset_issuer)
          const dstIsThis = isThis(p.asset_type, p.asset_code, p.asset_issuer)
          if (!srcIsThis && !dstIsThis) continue
          const srcCode = codeOf(p.source_asset_type, p.source_asset_code)
          const dstCode = codeOf(p.asset_type, p.asset_code)
          const fromMe = p.from === signerPublicKey
          const toMe = p.to === signerPublicKey
          if (fromMe && toMe) {
            // A swap: this asset went out if it was the one sold.
            const fee = fees.get(p)
            const amount = givenFor(p, fee)
            moves.push({
              tx: {
                id: p.id, type: 'swapped', amount, asset: srcCode,
                destAmount: p.amount ?? '0', destAsset: dstCode, counterparty: 'Stellar DEX',
                timestamp: when(p.created_at), hash: p.transaction_hash,
                ...(fee && { exchangeFee: { amount: fee.amount ?? '0', asset: srcCode } }),
              },
              dir: srcIsThis ? 'out' : 'in',
              amount: srcIsThis ? amount : (p.amount ?? '0'),
            })
          } else if (fromMe) {
            // Paid someone else, converting on the way: only the sold side was ours.
            if (!srcIsThis) continue
            const amount = p.source_amount ?? '0'
            moves.push({
              tx: { id: p.id, type: 'sent', amount, asset: srcCode, counterparty: p.to_muxed ?? p.to ?? '', timestamp: when(p.created_at), hash: p.transaction_hash },
              dir: 'out',
              amount,
            })
          } else {
            // Someone paid us, converting on the way: only what arrived is ours.
            if (!dstIsThis) continue
            const amount = p.amount ?? '0'
            moves.push({
              tx: { id: p.id, type: 'received', amount, asset: dstCode, counterparty: p.from ?? '', timestamp: when(p.created_at), hash: p.transaction_hash },
              dir: 'in',
              amount,
            })
          }
        }
      }
      // What came in to a deposit address has the name of that address, as on Home. Only for the very asset those take.
      const deposits = asDepositAsset({ code, issuer }) === null
        ? []
        : depositRows(walletAddress, signerPublicKey).filter((row) => row.asset === code)
      const byId = new Map(moves.map((move) => [move.tx.id, move]))
      // Horizon was asked for so many and no more: an older deposit would stand there as if nothing had been between.
      const oldest = payments.records[HISTORY_LIMIT - 1] as HorizonOp | undefined
      const since = oldest ? when(oldest.created_at) : 0
      setHistory(
        withDeposits(moves.map((move) => move.tx), deposits)
          .filter((tx) => tx.timestamp >= since)
          .map((tx) => byId.get(tx.id) ?? { tx, dir: 'in', amount: tx.amount }),
      )
    } catch (err) {
      console.error('[token]', err)
    } finally {
      setLoading(false)
    }
  }, [code, issuer, isNative, router])

  useEffect(() => { fetchData() }, [fetchData])

  useEffect(() => {
    let cancelled = false
    fetchPrice(isNative ? 'XLM' : code, isNative ? null : issuer)
      .then((p) => { if (!cancelled) setPrice(p) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [code, issuer, isNative])

  const fiat = balance !== null ? usdValue(balance, price) : null

  // Send opens on this asset when Veil knows it; the send screen refuses an
  // asset it cannot verify, so anything else opens plain.
  const sendHref = !isNative && verified && issuer
    ? `/send?asset=${encodeURIComponent(code)}&issuer=${encodeURIComponent(issuer)}`
    : '/send'
  const swapHref = isNative
    ? '/swap'
    : `/swap?from=${encodeURIComponent(code)}${issuer ? `&issuer=${encodeURIComponent(issuer)}` : ''}`
  // Swap only routes registered assets.
  const canSwap = isNative || verified

  const visible = history.filter((m) =>
    filter === 'all' ? true : filter === 'received' ? m.dir === 'in' : m.dir === 'out',
  )
  const inWallet = Number(contractBalance) > 0
  const figure = (is: string | null) => (is === null ? 'Could not be read just now' : `${formatTokenAmount(is)} ${code}`)
  const issuerUrl = issuer ? explorerAddressUrl(issuer) : null

  const goBack = () => {
    if (window.history.length > 1) router.back()
    else router.push('/dashboard')
  }

  return (
    <div className="wallet-shell">
      <main className="wallet-main wallet-main--wide">
        <button type="button" className="vw-backlink" onClick={goBack}>
          <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" />
          Back
        </button>

        {/* ── The asset and what you hold of it ── */}
        <section className="vw-panel vw-token-hero" aria-labelledby="token-title">
          <div className="vw-token-hero__id">
            <TokenIcon code={code} size={48} verified={verified} />
            <div className="vw-token-hero__names">
              <h1 id="token-title" className="vw-token-hero__name">
                {name}
                {!verified && <span className="vw-token-badge">Unverified</span>}
              </h1>
              <span className="vw-token-hero__sub">
                {isNative ? 'XLM · Stellar' : `${code} · ${issuer ? shortIssuer(issuer) : 'Unknown issuer'}`}
              </span>
            </div>
          </div>

          <div className="vw-token-hero__figures">
            {loading && balance === null ? (
              <div className="skeleton" style={{ width: 180, height: 44, borderRadius: 10 }} />
            ) : (
              <div className="vw-token-hero__balance">
                {balance === null ? '—' : formatTokenAmount(balance)}
                <span className="vw-token-hero__unit">{code}</span>
              </div>
            )}
            <div className="vw-token-hero__fiat">
              {fiat !== null ? `≈ ${formatFiat(fiat, currencyCode, fxRate)}` : 'No price yet'}
              {price !== null && price >= 0.01 && ` · ${formatFiat(price, currencyCode, fxRate)} per ${code}`}
            </div>
          </div>

          <div className="vw-token-actions">
            <button type="button" className="vw-pill" onClick={() => router.push(sendHref)}>
              <ArrowUpRight size={16} strokeWidth={2} aria-hidden="true" />
              Send
            </button>
            <button type="button" className="vw-pill" onClick={() => router.push('/receive')}>
              <ArrowDownLeft size={16} strokeWidth={2} aria-hidden="true" />
              Receive
            </button>
            {canSwap && (
              <button type="button" className="vw-pill" onClick={() => router.push(swapHref)}>
                <ArrowDownUp size={16} strokeWidth={2} aria-hidden="true" />
                Swap
              </button>
            )}
          </div>
        </section>

        <div className="vw-split">
          {/* First in page order, so a phone shows it before the history; the
              right-hand column on a wide screen. */}
          {(isNative || issuer) && (
            <aside className="vw-split__side">
              {/* An issued asset is mostly in the spending account alone, and there is nothing to say then. */}
              {!(loading && balance === null) && (isNative || inWallet || contractBalance === null) && (
                <div className="vw-panel vw-token-card">
                  <div className="vw-label">Where it is</div>
                  <div className="vw-token-kv">
                    <span>Spending account</span>
                    <span>{figure(feePayerBalance)}</span>
                  </div>
                  <div className="vw-token-kv">
                    <span>Your wallet’s own address</span>
                    <span>{figure(contractBalance)}</span>
                  </div>
                  {isNative && <p className="vw-token-note">Your spending account pays the network fees.</p>}
                  {inWallet && setup !== 'reading' && setup !== 'unknown' && (
                    <p className="vw-token-note">
                      {onlyUsedElsewhere(setup) ?? `To spend the ${code} in your wallet’s own address, move it to your spending account on Home first.`}
                    </p>
                  )}
                </div>
              )}

              {!isNative && issuer && (
                <div className="vw-panel vw-token-card">
                  <div className="vw-label">Issuer</div>
                  <p className="vw-token-issuer">{issuer}</p>
                  {!verified && (
                    <p className="vw-token-note vw-token-note--warn">
                      Veil doesn’t recognise this issuer. Anyone can create an asset called {code}, so
                      check where this one came from before you accept or trade it.
                    </p>
                  )}
                  {issuerUrl && (
                    <a className="vw-token-link" href={issuerUrl} target="_blank" rel="noopener noreferrer">
                      View the issuer on Stellar Expert
                      <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}
            </aside>
          )}

          {/* ── Activity ── */}
          <section className="vw-split__main" aria-label={`${code} activity`}>
            <div className="vw-panel vw-token-activity">
              <div className="vw-token-activity__head">
                <div className="vw-label">Activity</div>
                <div className="vw-token-activity__tools">
                  <div className="vw-token-filter" role="group" aria-label="Show">
                    {(['all', 'received', 'sent'] as const).map((f) => (
                      <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                        {f === 'all' ? 'All' : f === 'received' ? 'Received' : 'Sent'}
                      </button>
                    ))}
                  </div>
                  <button type="button" className="vw-token-refresh" aria-label="Refresh" onClick={() => fetchData()}>
                    <RefreshCw size={15} strokeWidth={2} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {loading && history.length === 0 ? (
                <PendingRows count={4} className="vw-listrow" />
              ) : visible.length === 0 ? (
                <p className="vw-token-empty">
                  {filter === 'all' ? `No ${code} activity yet.` : `No ${filter} ${code} yet.`}
                </p>
              ) : visible.map(({ tx, dir, amount }) => (
                <Row key={tx.id} className="vw-listrow" onClick={() => setSelectedTx(tx)}>
                  <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                    <span style={{ fontSize: '14px', fontWeight: 500 }}>
                      {tx.deposit ?? (tx.type === 'swapped' ? 'Swapped' : dir === 'in' ? 'Received' : 'Sent')}
                    </span>
                    <span className="vw-meta">
                      {tx.type === 'swapped' ? `${tx.asset} → ${tx.destAsset}` : tx.toSelf ? 'From yourself' : `${tx.deposit ? 'From ' : ''}${shortAddress(tx.counterparty)}`}
                      {formatWhen(tx.timestamp) ? ` · ${formatWhen(tx.timestamp)}` : ''}
                    </span>
                  </span>
                  <Amount className={`text-sm font-semibold shrink-0 ${dir === 'in' && !tx.toSelf ? 'text-up' : 'text-fg'}`}>
                    {(tx.toSelf ? '' : dir === 'in' ? '+' : '-') + formatTxAmount(amount) + ' ' + code}
                  </Amount>
                </Row>
              ))}
            </div>
          </section>
        </div>
      </main>

      {selectedTx && <TxDetailSheet tx={selectedTx} onClose={() => setSelectedTx(null)} />}
    </div>
  )
}
