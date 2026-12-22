'use client'

import { PageHeader, PendingRows, TokenIcon } from '@/components/ui/primitives'
import { useState, useEffect, useMemo } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Asset, Keypair } from '@stellar/stellar-sdk'
import { VeilMark } from '@/components/ui/VeilMark'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { PoolStatusNotice } from '@/components/PoolStatusNotice'
import { formatApy, reserveFor, reserveLabel, yearlyEarnings, type BlendReserve } from '@/lib/blendReserves'
import { formatTokenAmount } from '@/lib/formatTxAmount'
import { spendableNativeXlm } from '@/lib/reserves'
import { poolStatusInfo } from '@/lib/blendStatus'
import { getNetwork } from '@/lib/network'
import { beginTx, endTx } from '@/lib/txState'
import { requirePasskey } from '@/lib/passkeyAuth'
import { PasskeyCeremonyError, isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import {
  configuredPoolIds,
  loadBlendPools,
  loadBlendPositions,
  buildBlendSupplyXdr,
  buildBlendWithdrawAllXdr,
  buildBlendWithdrawXdr,
  type BlendPool,
  type BlendPosition,
} from '@/lib/blend'
import { depositedInto, interestEarned, recordDeposit, recordWithdrawn, recordWithdrawnAll } from '@/lib/blendDeposits'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { parseInvestPrefill } from './prefill'

const network = getNetwork()

/** Pool totals read best short: 382.1M, 68.5K. */
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

type HorizonBalance = { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }

/** The token contract a Horizon balance line is held through, or null. */
function balanceContractId(line: HorizonBalance): string | null {
  try {
    if (line.asset_type === 'native') return Asset.native().contractId(network.networkPassphrase)
    if ((line.asset_type === 'credit_alphanum4' || line.asset_type === 'credit_alphanum12') && line.asset_code && line.asset_issuer) {
      return new Asset(line.asset_code, line.asset_issuer).contractId(network.networkPassphrase)
    }
  } catch {
    // Not a valid asset: it cannot be the one being deposited.
  }
  return null
}

/** A Stellar amount string without trailing zeros, for the amount field. */
function trimAmount(raw: string): string {
  return raw.includes('.') ? raw.replace(/\.?0+$/, '') : raw
}

/**
 * What Earn says of a pool it no longer puts money into: what it pays now on
 * what the person has there, and which pool new deposits go to.
 */
function oldPoolNote(pool: BlendPool, positions: readonly BlendPosition[], depositPools: readonly BlendPool[]): string {
  const rates = positions
    .filter((pos) => pos.poolId === pool.id)
    .map((pos) => reserveFor(pool.reserves, pos.asset))
    .filter((reserve): reserve is BlendReserve => reserve !== null)
    .map((reserve) => `${formatApy(reserve.supplyApy)} a year on ${reserveLabel(reserve)}`)
  const pays = rates.length > 0 ? ` It pays ${rates.join(' and ')} now.` : ''
  const now = depositPools[0] ? `New deposits go into ${depositPools[0].name}.` : 'Nothing new goes into it.'
  return `${pool.name} is an older pool.${pays} ${now} You can take yours out here.`
}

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
  // What the spending account holds of the asset being deposited. Blend is
  // called by that account, so that is all a deposit can use.
  const [depositBalance, setDepositBalance] = useState<
    { status: 'loading' } | { status: 'ready'; raw: string } | { status: 'error' }
  >({ status: 'loading' })

  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [txHash, setTxHash] = useState<string | null>(null)

  // No pools configured for this network is a different message from pools
  // that would not load.
  const hasConfiguredPools = useMemo(() => configuredPoolIds().length > 0, [])

  // The best rate someone could actually take: a verified asset in a pool
  // that is accepting deposits.
  // A pool that money is only taken out of is read for its deposits, and never offered for new ones.
  const depositPools = pools.filter((pool) => !pool.takeOutOnly)
  const bestReserve = depositPools
    .filter((pool) => poolStatusInfo(pool.status).canSupply)
    .flatMap((pool) => pool.reserves.filter((reserve) => reserve.code !== null))
    .reduce<BlendReserve | null>((best, r) => (!best || r.supplyApy > best.supplyApy ? r : best), null)

  /** A deposit's asset code, from the verified codes the pool list resolved. */
  const positionCode = (pos: BlendPosition): string | null =>
    pools.find((pool) => pool.id === pos.poolId)?.reserves.find((r) => r.asset === pos.asset)?.code ?? null
  const poolName = (poolId: string): string =>
    pools.find((pool) => pool.id === poolId)?.name ?? `${poolId.slice(0, 6)}…`

  useEffect(() => {
    if (step !== 'deposit-form' || !accountAddress || !selectedAssetContract) return
    let cancelled = false
    setDepositBalance({ status: 'loading' })
    ;(async () => {
      try {
        const res = await fetch(`${network.horizonUrl}/accounts/${accountAddress}`)
        if (res.status === 404) {
          // The spending account is not on the network yet: it holds nothing.
          if (!cancelled) setDepositBalance({ status: 'ready', raw: '0' })
          return
        }
        if (!res.ok) throw new Error(`Horizon answered ${res.status}`)
        const data = await res.json()
        // Matched by token contract, which comes from code and issuer
        // together, so a look-alike asset with the same code never counts.
        const line = ((data.balances ?? []) as HorizonBalance[]).find(
          (b) => balanceContractId(b) === selectedAssetContract,
        )
        const raw = !line ? '0' : line.asset_type === 'native' ? spendableNativeXlm(data) : line.balance
        if (!cancelled) setDepositBalance({ status: 'ready', raw })
      } catch (err) {
        console.warn('[earn] could not read the spending account balance', err)
        if (!cancelled) setDepositBalance({ status: 'error' })
      }
    })()
    return () => { cancelled = true }
  }, [step, accountAddress, selectedAssetContract])

  const overBalance =
    depositBalance.status === 'ready' &&
    parseFloat(depositAmount) > Number(depositBalance.raw) + 1e-7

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
    const pool = pools.find((candidate) => !candidate.takeOutOnly && candidate.assets.includes(assetContract))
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
      const before = positions.find((p) => p.poolId === selectedPool.id && p.asset === assetContract)
      recordDeposit(accountAddress, selectedPool.id, assetContract, amountInStroops, BigInt(before?.deposited ?? '0'))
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

      const from = {
        poolId: selectedPosition.poolId,
        assetContract: selectedPosition.asset,
        supplierAddress: accountAddress,
        sourceAddress: accountAddress,
      }
      const xdr =
        withdrawPart !== null
          ? await buildBlendWithdrawXdr({ ...from, amount: withdrawPart })
          : await buildBlendWithdrawAllXdr({ ...from, value: BigInt(selectedPosition.deposited) })

      if (!xdr) throw new Error('Failed to build withdraw transaction.')

      const hash = await signAndSubmitSorobanXdr({
        xdr,
        signerSecret,
        rpcUrl: network.rpcUrl,
        networkPassphrase: network.networkPassphrase,
      })
      if (withdrawPart !== null) recordWithdrawn(accountAddress, selectedPosition.poolId, selectedPosition.asset, withdrawPart)
      else recordWithdrawnAll(accountAddress, selectedPosition.poolId, selectedPosition.asset)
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

  // What of the position can come out now when the pool has less free than all of it; null when all of it can.
  const withdrawPart =
    selectedPosition?.payable !== undefined && BigInt(selectedPosition.payable) < BigInt(selectedPosition.deposited)
      ? BigInt(selectedPosition.payable)
      : null

  // What went into the position being withdrawn, and its interest: both null when this device does not know.
  const withdrawPut =
    selectedPosition && accountAddress ? depositedInto(accountAddress, selectedPosition.poolId, selectedPosition.asset) : null
  const withdrawInterest = selectedPosition ? interestEarned(BigInt(selectedPosition.deposited), withdrawPut) : null

  return (
    <div className="wallet-shell">
      <nav className="wallet-nav">
        <button
          onClick={() => router.replace('/dashboard')}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--fg)',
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

      <main className="wallet-main wallet-main--wide">
        <PageHeader title="Earn" />
        <p className="vw-earn-lede">
          Lend what you hold to Blend, a lending app on Stellar, and earn interest
          paid by borrowers.
        </p>

        <div className="vw-split">
          {/* First in page order, so on a phone the disclosures and the best
              rate come before the pools, as in the mobile app. On a wide screen
              it is the right-hand column. */}
          <aside className="vw-split__side">
            {step === 'pools' && bestReserve && (
              <div className="vw-panel vw-earn-best">
                <div className="vw-sub">Best rate today</div>
                <div className="vw-earn-best__rate">{formatApy(bestReserve.supplyApy)}</div>
                <p className="vw-earn-best__note">
                  A year on {bestReserve.code}, paid by borrowers. The rate moves with demand.
                </p>
              </div>
            )}
            <div className="vw-panel vw-earn-disclosure">
              <div className="vw-label">Invest and yield disclosures</div>
              <p>
                Veil is a self-custody wallet, not a broker. Veil never takes custody, never performs KYC, and never gives advice.
              </p>
              <a
                href="https://docs.useveilapp.xyz/invest"
                target="_blank"
                rel="noopener noreferrer"
                className="vw-earn-disclosure__link"
              >
                How it works and risks
                <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
              </a>
            </div>
          </aside>

          <div className="vw-split__main">
            {/* ── Your deposits ── */}
            {step === 'pools' && positions.length > 0 && (
              <section className="vw-panel vw-earn-card" aria-label="Your deposits">
                <div className="vw-earn-card__head">
                  <div className="vw-label">Your deposits</div>
                </div>
                {positions.map((pos) => {
                  const code = positionCode(pos)
                  const interest = interestEarned(
                    BigInt(pos.deposited),
                    accountAddress ? depositedInto(accountAddress, pos.poolId, pos.asset) : null,
                  )
                  return (
                    <div key={`${pos.poolId}-${pos.asset}`} className="vw-earn-row vw-earn-row--position">
                      <span className="vw-earn-row__asset">
                        <TokenIcon code={code ?? '?'} size={36} />
                        <span className="vw-earn-row__text">
                          <span className="vw-earn-row__name">{code ?? `${pos.asset.slice(0, 6)}…`}</span>
                          <span className="vw-earn-row__sub">{poolName(pos.poolId)} pool</span>
                        </span>
                      </span>
                      <span className="vw-earn-row__figure">
                        <span className="vw-earn-row__value">
                          {formatTokenAmount(Number(pos.deposited) / 1e7)} {code ?? ''}
                        </span>
                        {interest !== null && interest > 0n && (
                          <span className="vw-earn-row__gain">+{formatTokenAmount(Number(interest) / 1e7)} earned</span>
                        )}
                      </span>
                      <button
                        type="button"
                        className="vw-pill"
                        onClick={() => { setSelectedPosition(pos); setStep('withdraw-form') }}
                      >
                        Withdraw
                      </button>
                    </div>
                  )
                })}
                {/* A pool Earn used before: money there stays the person's to take out, and none is added. */}
                {pools
                  .filter((pool) => pool.takeOutOnly && positions.some((pos) => pos.poolId === pool.id))
                  .map((pool) => (
                    <p key={pool.id} className="vw-earn-note">{oldPoolNote(pool, positions, depositPools)}</p>
                  ))}
              </section>
            )}

            {/* ── Pools ── */}
            {step === 'pools' && (
              loadingPools ? (
                <div className="vw-panel vw-earn-card">
                  <PendingRows count={2} className="vw-assetline" icon={38} />
                </div>
              ) : depositPools.length === 0 ? (
                <div className="vw-panel vw-earn-card">
                  <div className="vw-label">
                    {hasConfiguredPools ? 'Couldn’t load the pools' : 'No pools here yet'}
                  </div>
                  <p className="vw-earn-empty">
                    {hasConfiguredPools
                      ? `The lending pools on ${network.displayName} did not answer. Try again in a moment.`
                      : `There are no Blend pools on ${network.displayName} yet.`}
                  </p>
                  {hasConfiguredPools && accountAddress && (
                    <button
                      type="button"
                      className="vw-pill"
                      style={{ alignSelf: 'flex-start', marginTop: '14px' }}
                      onClick={() => loadData(accountAddress)}
                    >
                      Try again
                    </button>
                  )}
                </div>
              ) : (
                depositPools.map((pool) => (
                  <section key={pool.id} className="vw-panel vw-earn-card" aria-label={`${pool.name} pool`}>
                    <div className="vw-earn-card__head">
                      <div className="vw-label">{pool.name} pool</div>
                      <span className="vw-sub">Blend</span>
                    </div>
                    <PoolStatusNotice status={pool.status} />
                    {pool.reserves.length === 0 && (
                      <p className="vw-earn-empty">This pool is not lending any asset right now.</p>
                    )}
                    {/* One row per asset: each has its own rate, and you deposit that asset. */}
                    {pool.reserves.map((reserve) => (
                      <div key={reserve.asset} className="vw-earn-row vw-earn-row--reserve">
                        <span className="vw-earn-row__asset">
                          <TokenIcon code={reserve.code ?? '?'} size={36} />
                          <span className="vw-earn-row__text">
                            <span className="vw-earn-row__name">{reserve.code ?? 'Unverified asset'}</span>
                            <span className="vw-earn-row__sub vw-earn-row__supplied">
                              {compactNumber.format(reserve.totalSupplied)} supplied
                            </span>
                            <span className="vw-earn-row__rate vw-earn-row__rate--inline">
                              {formatApy(reserve.supplyApy)} a year
                            </span>
                            {!reserve.code && (
                              <span className="vw-earn-row__sub vw-earn-row__sub--id">{reserve.asset}</span>
                            )}
                          </span>
                        </span>
                        <span className="vw-earn-row__figure">
                          <span className="vw-earn-row__rate">{formatApy(reserve.supplyApy)}</span>
                          <span className="vw-earn-row__sub">a year</span>
                        </span>
                        <button
                          type="button"
                          className="vw-pill"
                          disabled={!poolStatusInfo(pool.status).canSupply}
                          aria-label={`Deposit ${reserve.code ?? 'this asset'} in the ${pool.name} pool`}
                          onClick={() => { setSelectedPool(pool); setSelectedAssetContract(reserve.asset); setStep('deposit-form') }}
                        >
                          Deposit
                        </button>
                      </div>
                    ))}
                  </section>
                ))
              )
            )}

            {/* ── Deposit form ── */}
            {step === 'deposit-form' && selectedPool && (
              <div className="vw-earn-form">
                <div className="vw-panel vw-earn-card">
                  <div className="vw-earn-card__head">
                    <div className="vw-label">
                      Deposit {selectedReserve ? reserveLabel(selectedReserve) : 'asset'}
                    </div>
                    <span className="vw-earn-row__rate">{formatApy(selectedReserve?.supplyApy)} a year</span>
                  </div>
                  <div className="vw-earn-amount">
                    <input
                      className="vw-swapleg__amount"
                      type="number"
                      inputMode="decimal"
                      placeholder="0"
                      aria-label="Amount to deposit"
                      value={depositAmount}
                      onChange={(e) => setDepositAmount(e.target.value)}
                    />
                    <span className="vw-tokenchip vw-tokenchip--static">
                      <TokenIcon code={selectedReserve?.code ?? '?'} size={26} />
                      <span>{selectedReserve?.code ?? 'Asset'}</span>
                    </span>
                  </div>
                  {depositBalance.status === 'loading' && (
                    <p className="vw-earn-balance">Checking your spending account…</p>
                  )}
                  {depositBalance.status === 'ready' && (
                    Number(depositBalance.raw) > 0 ? (
                      <p className={`vw-earn-balance${overBalance ? ' vw-earn-balance--over' : ''}`}>
                        <span>
                          {overBalance ? 'More than your spending account holds · ' : ''}
                          {formatTokenAmount(depositBalance.raw)} {selectedReserve?.code ?? ''} available
                        </span>
                        <button
                          type="button"
                          className="vw-swapleg__max"
                          onClick={() => setDepositAmount(trimAmount(depositBalance.raw))}
                        >
                          Max
                        </button>
                      </p>
                    ) : (
                      <p className="vw-earn-balance">
                        Your spending account has no {selectedReserve?.code ?? 'of this asset'} to deposit.
                      </p>
                    )
                  )}
                  {!overBalance && yearlyEarnings(depositAmount, selectedReserve?.supplyApy) !== null && (
                    <p className="vw-earn-note">
                      About{' '}
                      <span style={{ color: 'var(--up)' }}>
                        {yearlyEarnings(depositAmount, selectedReserve?.supplyApy)} {selectedReserve?.code ?? ''}
                      </span>{' '}
                      a year at today&apos;s rate.
                    </p>
                  )}
                  {selectedReserve && selectedReserve.supplyApy === 0 && (
                    <p className="vw-earn-note" style={{ color: 'var(--accent)' }}>
                      {reserveLabel(selectedReserve)} is earning nothing in this pool right now.
                    </p>
                  )}
                  <p className="vw-earn-note">
                    It goes into the {selectedPool.name} pool on Blend, another team’s contracts, and is lent out from there.
                    Veil does not hold it or insure it, and it can be lost. The rate changes all the time.
                  </p>
                  <p className="vw-earn-note">
                    Withdrawals go back to your spending account. When most of the pool is lent out, taking yours back may
                    take time.
                  </p>
                </div>
                <PoolStatusNotice status={selectedPool.status} />
                <button
                  className="btn-gold"
                  onClick={handleDeposit}
                  disabled={!depositAmount || parseFloat(depositAmount) <= 0 || overBalance || !poolStatusInfo(selectedPool.status).canSupply}
                >
                  Deposit
                </button>
                <button className="btn-ghost" onClick={() => setStep('pools')}>
                  Cancel
                </button>
              </div>
            )}

            {/* ── Withdraw form ── */}
            {step === 'withdraw-form' && selectedPosition && (
              <div className="vw-earn-form">
                <div className="vw-panel vw-earn-card">
                  <div className="vw-earn-card__head">
                    <div className="vw-label">Withdraw {positionCode(selectedPosition) ?? ''}</div>
                    <span className="vw-sub">{poolName(selectedPosition.poolId)} pool</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem', marginTop: '0.5rem' }}>
                    {withdrawPut !== null && (
                      <Row label="Deposited" value={formatTokenAmount(Number(withdrawPut) / 1e7)} />
                    )}
                    {withdrawInterest !== null && (
                      <Row label="Interest earned" value={`+${formatTokenAmount(Number(withdrawInterest) / 1e7)}`} />
                    )}
                    <Row label="Worth now" value={formatTokenAmount(Number(selectedPosition.deposited) / 1e7)} />
                  </div>
                  {withdrawPut === null && (
                    <p className="vw-earn-note">This device has no record of what went in, so the interest is not shown.</p>
                  )}
                  <p className="vw-earn-note">
                    {withdrawPart === null
                      ? 'Everything you deposited comes back with its interest, to your spending account.'
                      : `The pool has lent out most of what is in it, so ${formatTokenAmount(Number(withdrawPart) / 1e7)} of this can come out now, to your spending account. The rest stays in, earning, until borrowers repay.`}
                  </p>
                </div>
                <button className="btn-gold" onClick={handleWithdraw} disabled={withdrawPart === 0n}>
                  {withdrawPart === null ? 'Withdraw all' : `Withdraw ${formatTokenAmount(Number(withdrawPart) / 1e7)}`}
                </button>
                <button className="btn-ghost" onClick={() => setStep('pools')}>
                  Cancel
                </button>
              </div>
            )}

            {/* ── Waiting for the passkey ── */}
            {(step === 'depositing' || step === 'withdrawing') && (
              <div className="vw-panel vw-earn-card vw-earn-state">
                <div className="spinner spinner-light" />
                <p style={{ fontWeight: 600 }}>Waiting for passkey…</p>
                <p className="vw-earn-note" style={{ marginTop: 0 }}>Approve with your passkey to continue.</p>
              </div>
            )}

            {/* ── Success ── */}
            {(step === 'deposit-done' || step === 'withdraw-done') && (
              <div className="vw-panel vw-earn-card vw-earn-state">
                <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
                  <circle cx="20" cy="20" r="19" stroke="var(--up)" strokeWidth="1.5" />
                  <path d="M13 20.5l5 5 9-9" stroke="var(--up)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <p className="font-lora font-semibold text-[1.25rem]">
                  {step === 'deposit-done' ? 'Deposit complete' : 'Withdrawal complete'}
                </p>
                {txHash && (
                  <p className="font-mono text-[12px] text-faint break-all">{txHash.slice(0, 20)}…</p>
                )}
                <button className="btn-gold" onClick={() => { setStep('pools'); setTxHash(null) }}>
                  Back to Earn
                </button>
              </div>
            )}

            {/* ── Error ── */}
            {step === 'error' && (
              <div className="vw-panel vw-earn-card vw-earn-state">
                <p style={{ fontWeight: 600 }}>Transaction failed</p>
                <p className="vw-earn-note" style={{ marginTop: 0 }}>{errorMsg}</p>
                <button className="btn-ghost" onClick={() => setStep('pools')}>
                  Try again
                </button>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
      <span style={{ fontSize: '0.8125rem', color: 'var(--muted)', flexShrink: 0 }}>{label}</span>
      <span style={{ fontSize: '0.875rem', textAlign: 'right', wordBreak: 'break-all' }}>{value}</span>
    </div>
  )
}
