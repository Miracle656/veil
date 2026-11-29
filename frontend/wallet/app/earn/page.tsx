'use client'

import { PageHeader } from '@/components/ui/primitives'
import { useState, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Asset, Keypair } from '@stellar/stellar-sdk'
import { VeilMark } from '@/components/ui/VeilMark'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { PoolStatusNotice } from '@/components/PoolStatusNotice'
import { formatApy, reserveFor, reserveLabel, yearlyEarnings } from '@/lib/blendReserves'
import { poolStatusInfo } from '@/lib/blendStatus'
import { getNetwork } from '@/lib/network'
import { beginTx, endTx } from '@/lib/txState'
import { requirePasskey } from '@/lib/passkeyAuth'
import { PasskeyCeremonyError, isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import {
  loadBlendPools,
  loadBlendPositions,
  buildBlendSupplyXdr,
  buildBlendWithdrawXdr,
  type BlendPool,
  type BlendPosition,
} from '@/lib/blend'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { parseInvestPrefill } from './prefill'

const network = getNetwork()

type EarnStep = 'pools' | 'deposit-form' | 'depositing' | 'deposit-done' | 'withdraw-form' | 'withdrawing' | 'withdraw-done' | 'error'

export default function EarnPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  useInactivityLock()

  const [step, setStep] = useState<EarnStep>('pools')
  const [accountAddress, setAccountAddress] = useState<string | null>(null)

  const [pools, setPools] = useState<BlendPool[]>([])
  const [positions, setPositions] = useState<BlendPosition[]>([])
  const [loadingPools, setLoadingPools] = useState(true)

  const [selectedPool, setSelectedPool] = useState<BlendPool | null>(null)
  const [selectedAssetContract, setSelectedAssetContract] = useState<string | null>(null)
  // Every rate on the deposit form is read from this row, the asset being deposited.
  const selectedReserve = selectedPool ? reserveFor(selectedPool.reserves, selectedAssetContract) : null
  const [depositAmount, setDepositAmount] = useState('')
  const [selectedPosition, setSelectedPosition] = useState<BlendPosition | null>(null)

  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [txHash, setTxHash] = useState<string | null>(null)

  // ── Load session ──
  useEffect(() => {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) { router.replace('/lock'); return }

    const signerSecret =
      walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
    const signerPublic = walletLocal.getItem('veil_signer_public_key')

    if (!signerSecret && !signerPublic) {
      setErrorMsg('Signing key not found. Return to dashboard and set up a fee-payer first.')
      setStep('error')
      return
    }

    const resolvedAddress = signerSecret
      ? Keypair.fromSecret(signerSecret).publicKey()
      : signerPublic!

    setAccountAddress(resolvedAddress)
    loadData(resolvedAddress)
  }, [router])

  async function loadData(addr: string) {
    setLoadingPools(true)
    const [p, pos] = await Promise.all([
      loadBlendPools(),
      loadBlendPositions(addr),
    ])
    setPools(p)
    setPositions(pos)
    setLoadingPools(false)
  }

  useEffect(() => {
    const prefill = parseInvestPrefill(`?${searchParams.toString()}`)
    if (!prefill || pools.length === 0) return
    const assetContract = new Asset(prefill.asset, prefill.issuer).contractId(network.networkPassphrase)
    const pool = pools.find((candidate) => candidate.assets.includes(assetContract))
    if (!pool) return
    setSelectedPool(pool)
    setSelectedAssetContract(assetContract)
    setDepositAmount(prefill.amount)
    setStep('deposit-form')
  }, [pools, searchParams])

  // ── Deposit ──
  async function handleDeposit() {
    if (!selectedPool || !accountAddress || !depositAmount) return
    beginTx()
    setStep('depositing')
    setErrorMsg(null)
    try {
      await requirePasskey()

      const signerSecret =
        walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
      if (!signerSecret) throw new Error('Signing key not found. Please unlock wallet again.')

      const amountInStroops = BigInt(Math.round(parseFloat(depositAmount) * 1e7))
      // Use XLM native asset contract for XLM pools, or first asset otherwise
      // The asset is the one whose rate was shown. There is no fallback to
      // "the pool's first asset": that is how XLM got deposited under a rate
      // that was not XLM's.
      const assetContract = selectedAssetContract
      if (!assetContract || !reserveFor(selectedPool.reserves, assetContract)) {
        throw new Error('Choose which asset to deposit first.')
      }

      const xdr = await buildBlendSupplyXdr({
        poolId: selectedPool.id,
        assetContract,
        amountInStroops,
        supplierAddress: accountAddress,
        sourceAddress: accountAddress,
      })

      if (!xdr) throw new Error('Failed to build deposit transaction.')

      const hash = await signAndSubmitSorobanXdr({
        xdr,
        signerSecret,
        rpcUrl: network.rpcUrl,
        networkPassphrase: network.networkPassphrase,
      })
      setTxHash(hash)
      setStep('deposit-done')
      // Refresh positions
      loadData(accountAddress)
    } catch (err: unknown) {
      // Return to the deposit form untouched; no deposit was submitted.
      if (isPasskeyCancellation(err)) {
        setErrorMsg(null)
        setStep('deposit-form')
        return
      }
      const msg = err instanceof PasskeyCeremonyError ? err.message : err instanceof Error ? err.message : String(err)
      if (msg.toLowerCase().includes('utilization') || msg.toLowerCase().includes('cap')) {
        setErrorMsg('Pool is at capacity — deposits temporarily unavailable.')
      } else {
        setErrorMsg(msg)
      }
      setStep('error')
    } finally {
      endTx()
    }
  }

  // ── Withdraw ──
  async function handleWithdraw() {
    if (!selectedPosition || !accountAddress) return
    beginTx()
    setStep('withdrawing')
    setErrorMsg(null)
    try {
      await requirePasskey()

      const signerSecret =
        walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
      if (!signerSecret) throw new Error('Signing key not found. Please unlock wallet again.')

      const bTokenAmount = BigInt(selectedPosition.bTokenBalance)

      const xdr = await buildBlendWithdrawXdr({
        poolId: selectedPosition.poolId,
        assetContract: selectedPosition.asset,
        bTokenAmount,
        supplierAddress: accountAddress,
        sourceAddress: accountAddress,
      })

      if (!xdr) throw new Error('Failed to build withdraw transaction.')

      const hash = await signAndSubmitSorobanXdr({
        xdr,
        signerSecret,
        rpcUrl: network.rpcUrl,
        networkPassphrase: network.networkPassphrase,
      })
      setTxHash(hash)
      setStep('withdraw-done')
      loadData(accountAddress)
    } catch (err: unknown) {
      if (isPasskeyCancellation(err)) {
        setErrorMsg(null)
        setStep('withdraw-form')
        return
      }
      const msg = err instanceof PasskeyCeremonyError ? err.message : err instanceof Error ? err.message : String(err)
      setErrorMsg(msg)
      setStep('error')
    } finally {
      endTx()
    }
  }

  return (
    <div className="wallet-shell">
      <nav className="wallet-nav">
        <button
          onClick={() => router.replace('/dashboard')}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--off-white)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.375rem',
            fontSize: '0.875rem',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Dashboard
        </button>
        <VeilMark size={22} />
        <div style={{ width: 40 }} />
      </nav>

      <main className="wallet-main">
        <div style={{ marginBottom: '1.75rem' }}>
          <PageHeader eyebrow="Yield" title="Earn" />
        </div>
        <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.4)', marginBottom: '1.25rem' }}>
          Deposit XLM or USDC into Blend Protocol to earn yield on-chain.
        </p>

        {/* ── Invest & Yield Disclosures ── */}
        <div
          className="card"
          style={{
            marginBottom: '1.75rem',
            padding: '1rem',
            border: '1px solid var(--border-dim)',
            background: 'rgba(255,255,255,0.02)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 240px' }}>
              <p
                style={{
                  fontSize: '0.6875rem',
                  fontFamily: 'Anton, Impact, sans-serif',
                  letterSpacing: '0.06em',
                  color: 'var(--gold)',
                  marginBottom: '0.25rem',
                }}
              >
                INVEST &amp; YIELD DISCLOSURES
              </p>
              <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.6)', lineHeight: 1.4, margin: 0 }}>
                Veil is a self-custody wallet, not a broker. Veil never takes custody, never performs KYC, and never gives advice.
              </p>
            </div>
            <a
              href="https://docs.useveilapp.xyz/invest"
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost"
              style={{
                fontSize: '0.75rem',
                padding: '0.4rem 0.75rem',
                border: '1px solid var(--border-dim)',
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.25rem',
                color: 'var(--off-white)',
                flexShrink: 0,
              }}
            >
              How it works &amp; risks ↗
            </a>
          </div>
        </div>

        {/* ── Existing Positions ── */}
        {positions.length > 0 && (
          <div style={{ marginBottom: '1.5rem' }}>
            <p
              style={{
                fontSize: '0.75rem',
                fontFamily: 'Anton, Impact, sans-serif',
                letterSpacing: '0.06em',
                color: 'rgba(246,247,248,0.4)',
                marginBottom: '0.75rem',
              }}
            >
              YOUR POSITIONS
            </p>
            {positions.map((pos) => (
              <div
                key={`${pos.poolId}-${pos.asset}`}
                className="card"
                style={{ marginBottom: '0.75rem', padding: '1rem' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                  <span style={{ fontWeight: 500 }}>{pos.asset.slice(0, 8)}…</span>
                  <span style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.4)' }}>
                    Pool: {pos.poolId.slice(0, 6)}…
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem' }}>
                  <span style={{ color: 'rgba(246,247,248,0.5)' }}>Deposited</span>
                  <span style={{ fontFamily: 'Inconsolata, monospace' }}>
                    {(Number(pos.deposited) / 1e7).toFixed(4)}
                  </span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '0.8125rem',
                    marginTop: '0.25rem',
                  }}
                >
                  <span style={{ color: 'rgba(246,247,248,0.5)' }}>Accrued interest</span>
                  <span style={{ fontFamily: 'Inconsolata, monospace', color: 'var(--teal)' }}>
                    +{(Number(pos.accruedInterest) / 1e7).toFixed(6)}
                  </span>
                </div>
                <button
                  className="btn-ghost"
                  style={{ marginTop: '0.75rem', width: '100%', fontSize: '0.8125rem', padding: '0.5rem' }}
                  onClick={() => { setSelectedPosition(pos); setStep('withdraw-form') }}
                >
                  Withdraw
                </button>
              </div>
            ))}
          </div>
        )}

        {/* ── Backstop entry point (distinct from lending pools list; no rate rendered) ── */}
        <div
          className="card"
          style={{
            marginBottom: '1.75rem',
            padding: '1.25rem',
            border: '1px solid var(--border-dim)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
            <span style={{ fontWeight: 600, fontSize: '1rem', color: 'var(--off-white)' }}>Backstop</span>
            <span
              style={{
                fontSize: '0.6875rem',
                border: '1px solid var(--gold)',
                color: 'var(--gold)',
                padding: '0.15rem 0.4rem',
                borderRadius: '4px',
              }}
            >
              Higher risk
            </span>
          </div>
          <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.6)', lineHeight: 1.4, marginBottom: '1rem' }}>
            Back a pool&apos;s safety net for BLND emissions and a share of its interest. Unlike lending, the
            value can fall and withdrawals are queued.
          </p>
          <button
            className="btn-ghost"
            style={{ width: '100%', fontSize: '0.875rem', padding: '0.5rem' }}
            onClick={() => router.push('/backstop')}
          >
            Open backstop
          </button>
        </div>

        {/* ── Pool list ── */}
        {step === 'pools' && (
          <>
            <p
              style={{
                fontSize: '0.75rem',
                fontFamily: 'Anton, Impact, sans-serif',
                letterSpacing: '0.06em',
                color: 'rgba(246,247,248,0.4)',
                marginBottom: '0.75rem',
              }}
            >
              AVAILABLE POOLS
            </p>

            {loadingPools ? (
              <div style={{ textAlign: 'center', padding: '2rem 0' }}>
                <div className="spinner spinner-light" />
              </div>
            ) : pools.length === 0 ? (
              <div className="card" style={{ textAlign: 'center', padding: '2rem' }}>
                <p style={{ color: 'rgba(246,247,248,0.4)', fontSize: '0.875rem' }}>Coming soon</p>
                <p style={{ color: 'rgba(246,247,248,0.25)', fontSize: '0.8125rem', marginTop: '0.5rem' }}>
                  No Blend pools available on this network.
                </p>
              </div>
            ) : (
              pools.map((pool) => (
                <div
                  key={pool.id}
                  className="card"
                  style={{
                    marginBottom: '0.75rem',
                    padding: '1rem',
                    border:
                      selectedPool?.id === pool.id
                        ? '1px solid var(--gold)'
                        : '1px solid var(--border-dim)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                    <span style={{ fontWeight: 500 }}>{pool.name}</span>
                  </div>
                  <PoolStatusNotice status={pool.status} />
                  {pool.reserves.length === 0 && (
                    <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.4)' }}>
                      This pool is not lending any asset right now.
                    </p>
                  )}
                  {/* One row per asset: each has its own rate, and you deposit that asset. */}
                  {pool.reserves.map((reserve) => (
                    <div
                      key={reserve.asset}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                        padding: '0.625rem 0',
                        borderTop: '1px solid var(--border-dim)',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: '1 1 8rem' }}>
                        <div style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
                          {reserve.code ?? 'Unverified asset'}
                        </div>
                        {!reserve.code && (
                          <div style={{ fontSize: '0.6875rem', color: 'rgba(246,247,248,0.4)', overflowWrap: 'anywhere' }}>
                            {reserve.asset}
                          </div>
                        )}
                        <div style={{ fontSize: '0.75rem', color: 'rgba(246,247,248,0.4)' }}>
                          {reserve.totalSupplied.toLocaleString('en-US', { maximumFractionDigits: 0 })} supplied
                        </div>
                      </div>
                      <span style={{ fontFamily: 'Inconsolata, monospace', color: 'var(--teal)', fontWeight: 600 }}>
                        {formatApy(reserve.supplyApy)} APY
                      </span>
                      <button
                        className="btn-secondary"
                        style={{ fontSize: '0.875rem', padding: '0.5rem 0.75rem' }}
                        disabled={!poolStatusInfo(pool.status).canSupply}
                        onClick={() => { setSelectedPool(pool); setSelectedAssetContract(reserve.asset); setStep('deposit-form') }}
                      >
                        Deposit {reserve.code ?? ''}
                      </button>
                    </div>
                  ))}
                </div>
              ))
            )}
          </>
        )}

        {/* ── Deposit form ── */}
        {step === 'deposit-form' && selectedPool && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '1rem' }}>
            <div className="card" style={{ padding: '1.25rem' }}>
              <p style={{ fontSize: '0.75rem', color: 'rgba(246,247,248,0.4)', marginBottom: '0.5rem' }}>
                Pool: {selectedPool.name} · {selectedReserve ? reserveLabel(selectedReserve) : 'asset'} · Est. APY{' '}
                {formatApy(selectedReserve?.supplyApy)}
              </p>
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                <input
                  className="input-field"
                  type="number"
                  placeholder="Amount"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  style={{ flex: 1, fontSize: '1.5rem', background: 'none', border: 'none', padding: 0 }}
                />
                <span style={{ color: 'rgba(246,247,248,0.4)', fontSize: '0.875rem' }}>
                  {selectedReserve?.code ?? 'asset'}
                </span>
              </div>
              {yearlyEarnings(depositAmount, selectedReserve?.supplyApy) !== null && (
                <p style={{ fontSize: '0.75rem', color: 'rgba(246,247,248,0.35)', marginTop: '0.5rem' }}>
                  Est. earned in 1 year:{' '}
                  <span style={{ color: 'var(--teal)' }}>
                    {yearlyEarnings(depositAmount, selectedReserve?.supplyApy)} {selectedReserve?.code ?? ''}
                  </span>
                </p>
              )}
              {selectedReserve && selectedReserve.supplyApy === 0 && (
                <p style={{ fontSize: '0.75rem', color: 'var(--gold)', marginTop: '0.5rem' }}>
                  {reserveLabel(selectedReserve)} is earning nothing in this pool right now.
                </p>
              )}
            </div>
            <PoolStatusNotice status={selectedPool.status} />
            <button
              className="btn-gold"
              onClick={handleDeposit}
              disabled={!depositAmount || parseFloat(depositAmount) <= 0 || !poolStatusInfo(selectedPool.status).canSupply}
            >
              Deposit &amp; earn
            </button>
            <button className="btn-ghost" onClick={() => setStep('pools')}>
              Cancel
            </button>
          </div>
        )}

        {/* ── Withdraw form ── */}
        {step === 'withdraw-form' && selectedPosition && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '1rem' }}>
            <div className="card" style={{ padding: '1.25rem' }}>
              <p style={{ fontSize: '0.875rem', marginBottom: '0.75rem', fontWeight: 500 }}>
                Withdraw from pool {selectedPosition.poolId.slice(0, 8)}…
              </p>
              <Row
                label="Deposited"
                value={(Number(selectedPosition.deposited) / 1e7).toFixed(4)}
              />
              <div style={{ marginTop: '0.5rem' }}>
                <Row
                  label="Accrued interest"
                  value={`+${(Number(selectedPosition.accruedInterest) / 1e7).toFixed(6)}`}
                />
              </div>
              <p style={{ fontSize: '0.75rem', color: 'rgba(246,247,248,0.35)', marginTop: '0.75rem' }}>
                All bTokens will be redeemed for the underlying asset.
              </p>
            </div>
            <button className="btn-gold" onClick={handleWithdraw}>
              Withdraw all
            </button>
            <button className="btn-ghost" onClick={() => setStep('pools')}>
              Cancel
            </button>
          </div>
        )}

        {/* ── Loading states ── */}
        {(step === 'depositing' || step === 'withdrawing') && (
          <div className="card" style={{ textAlign: 'center' }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '1rem' }}>
              <div className="spinner spinner-light" />
            </div>
            <p style={{ fontWeight: 500 }}>Waiting for passkey…</p>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.4)', marginTop: '0.5rem' }}>
              Approve with Face ID / fingerprint to continue
            </p>
          </div>
        )}

        {/* ── Success ── */}
        {(step === 'deposit-done' || step === 'withdraw-done') && (
          <div
            className="card"
            style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', textAlign: 'center' }}
          >
            <svg width="40" height="40" viewBox="0 0 40 40" fill="none" style={{ margin: '0 auto' }}>
              <circle cx="20" cy="20" r="19" stroke="var(--teal)" strokeWidth="1.5" />
              <path
                d="M13 20.5l5 5 9-9"
                stroke="var(--teal)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <div>
              <p
                style={{
                  fontFamily: 'Lora, Georgia, serif',
                  fontWeight: 600,
                  fontStyle: 'italic',
                  fontSize: '1.25rem',
                }}
              >
                {step === 'deposit-done' ? 'Deposit successful' : 'Withdrawal successful'}
              </p>
              {txHash && (
                <p
                  style={{
                    fontSize: '0.75rem',
                    color: 'rgba(246,247,248,0.35)',
                    fontFamily: 'Inconsolata, monospace',
                    marginTop: '0.5rem',
                    wordBreak: 'break-all',
                  }}
                >
                  {txHash.slice(0, 20)}...
                </p>
              )}
            </div>
            <button className="btn-gold" onClick={() => { setStep('pools'); setTxHash(null) }}>
              Back to Earn
            </button>
          </div>
        )}

        {/* ── Error ── */}
        {step === 'error' && (
          <div
            className="card"
            style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', textAlign: 'center' }}
          >
            <div style={{ color: 'var(--teal)', fontSize: '2.5rem' }}>!</div>
            <div>
              <p style={{ fontWeight: 500 }}>Transaction failed</p>
              <p
                style={{
                  fontSize: '0.8125rem',
                  color: 'rgba(246,247,248,0.4)',
                  marginTop: '0.5rem',
                }}
              >
                {errorMsg}
              </p>
            </div>
            <button className="btn-ghost" onClick={() => setStep('pools')}>
              Try again
            </button>
          </div>
        )}
      </main>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
      <span style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.4)', flexShrink: 0 }}>{label}</span>
      <span style={{ fontSize: '0.875rem', textAlign: 'right', wordBreak: 'break-all' }}>{value}</span>
    </div>
  )
}
