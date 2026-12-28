'use client'

/**
 * Earn: lend what the spending account holds through Blend, and take it back.
 *
 * On mainnet it follows Yield (app/yield): the same switch, 1 to 100 USDC, the
 * same pool, and the same code that checks, signs and sends
 * (lib/yield/move.ts). While Yield is closed there, Earn takes no new
 * deposits. What a person has in any pool is always shown and can always be
 * taken out, and a pool that did not answer is named, never left out.
 */
import { PageHeader, PendingRows, TokenIcon } from '@/components/ui/primitives'
import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Asset, Keypair } from '@stellar/stellar-sdk'
import { VeilMark } from '@/components/ui/VeilMark'
import { explorer } from '@/components/defi/screen'
import { TryTestnet } from '@/components/defi/TryTestnet'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { useFee } from '@/hooks/useYield'
import { PoolStatusNotice } from '@/components/PoolStatusNotice'
import { BACKSTOP_DISCLOSURE_COPY } from '@veil/backstop-disclosure'
import { formatApy, reserveFor, reserveLabel, yearlyEarnings, type BlendReserve } from '@/lib/blendReserves'
import { formatTokenAmount } from '@/lib/formatTxAmount'
import { spendableNativeXlm } from '@/lib/reserves'
import { poolStatusInfo } from '@/lib/blendStatus'
import { NO_PASSKEY_HERE, hasNoPasskeyHere, keyOnlyHereText, spendingKeyOnlyHere } from '@/lib/feePayer'
import { getNetwork } from '@/lib/network'
import { beginTx, endTx } from '@/lib/txState'
import { takeLinkOut } from '@/lib/linkInAddress'
import { requirePasskey } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import { UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import {
  configuredPoolIds,
  readLending,
  buildBlendSupplyXdr,
  buildBlendWithdrawAllXdr,
  buildBlendWithdrawXdr,
  type BlendPool,
  type BlendPosition,
  type Lending,
} from '@/lib/blend'
import { depositedInto, doubtRecord, interestEarned, recordDeposit, recordWithdrawn, recordWithdrawnAll } from '@/lib/blendDeposits'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { depositProblem, feeWords, gettingItBack, withdrawalWords, xlmNeeded } from '@/lib/yield/lend'
import { MAINNET_USDC } from '@/lib/yield/mainnet'
import { putIn, takeOutAll } from '@/lib/yield/move'
import { depositLimits, yieldIsOpen } from '@/lib/yield/open'
import { depositRefusal, listedPlace } from '@/lib/yield/places'
import { spendingFundsOf, type SpendingFunds } from '@/lib/yield/spending'
import { halfMoveOf } from '@/lib/yield/unfinished'
import { formatUnits, parseUnits } from '@/lib/yield/units'
import { parseInvestPrefill } from './prefill'

const network = getNetwork()
const mainnet = network.name === 'mainnet'

/** What Earn says of new deposits while Yield is closed on mainnet (lib/yield/openToAll.ts). */
const CLOSED = 'New deposits are closed for now.'

/** Blend's own pages on lending there, each read on 22 December 2026. */
const BLEND_DOCS = {
  lending: 'https://docs.blend.capital/users/lending-borrowing/lending',
  risks: 'https://docs.blend.capital/users/general-faq#are-there-risks-when-using-blend',
}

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
function oldPoolNote(pool: BlendPool, positions: readonly BlendPosition[], depositPools: readonly BlendPool[], open: boolean): string {
  const rates = positions
    .filter((pos) => pos.poolId === pool.id)
    .map((pos) => reserveFor(pool.reserves, pos.asset))
    .filter((reserve): reserve is BlendReserve => reserve !== null)
    .map((reserve) => `${formatApy(reserve.supplyApy)} a year on ${reserveLabel(reserve)}`)
  const pays = rates.length > 0 ? ` It pays ${rates.join(' and ')} now.` : ''
  const now = !open ? CLOSED : depositPools[0] ? `New deposits go into ${depositPools[0].name}.` : 'Nothing new goes into it.'
  return `${pool.name} is an older pool.${pays} ${now} You can take yours out here.`
}

type EarnStep = 'pools' | 'deposit-form' | 'depositing' | 'deposit-done' | 'withdraw-form' | 'withdrawing' | 'withdraw-done' | 'error' | 'no-key'

export default function EarnPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  useInactivityLock()

  const [step, setStep] = useState<EarnStep>('pools')
  const [accountAddress, setAccountAddress] = useState<string | null>(null)
  // Both the deposit and the withdrawal ask for the passkey.
  const noPasskey = accountAddress !== null && hasNoPasskeyHere()

  const [{ pools, positions, unread }, setLending] = useState<Lending>({ pools: [], positions: [], unread: [] })
  /** Whether new deposits are taken: always on testnet, and on mainnet when Yield is open in this browser. */
  const [open, setOpen] = useState(!mainnet)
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
  /** What a finished withdrawal left to say: what stays in the pool. */
  const [doneNote, setDoneNote] = useState<string | null>(null)
  /** Sent, and not confirmed: it may have gone through. */
  const [unconfirmed, setUnconfirmed] = useState(false)
  /** On mainnet, what the spending account holds, USDC and XLM: null when it is not on the network, undefined when unknown. */
  const [funds, setFunds] = useState<SpendingFunds | null | undefined>(undefined)

  // No pools configured for this network is a different message from pools
  // that would not load.
  const hasConfiguredPools = useMemo(() => configuredPoolIds().length > 0, [])

  // The best rate someone could actually take: a verified asset in a pool
  // that is accepting deposits.
  // A pool that money is only taken out of is read for its deposits, and never offered for new ones.
  const depositPools = pools
    .filter((pool) => !pool.takeOutOnly)
    // On mainnet it is USDC alone, as on Yield.
    .map((pool) => (mainnet ? { ...pool, reserves: pool.reserves.filter((reserve) => reserve.asset === MAINNET_USDC.contract) } : pool))
  /** Why the pool takes no deposit from here now, or null. */
  const refusedBy = (pool: BlendPool): string | null =>
    mainnet ? depositRefusal(pool.status, 'mainnet') : poolStatusInfo(pool.status).canSupply ? null : 'This pool is not taking deposits.'
  const bestReserve = depositPools
    .filter((pool) => refusedBy(pool) === null)
    .flatMap((pool) => pool.reserves.filter((reserve) => reserve.code !== null))
    .reduce<BlendReserve | null>((best, r) => (!best || r.supplyApy > best.supplyApy ? r : best), null)

  /** A deposit's asset code, from the verified codes the pool list resolved. */
  const positionCode = (pos: BlendPosition): string | null =>
    pools.find((pool) => pool.id === pos.poolId)?.reserves.find((r) => r.asset === pos.asset)?.code ?? null
  const poolName = (poolId: string): string =>
    pools.find((pool) => pool.id === poolId)?.name ?? `${poolId.slice(0, 6)}…`

  useEffect(() => {
    if (!accountAddress) return
    if (!(step === 'deposit-form' && selectedAssetContract) && !(mainnet && step === 'withdraw-form')) return
    let cancelled = false
    setDepositBalance({ status: 'loading' })
    setFunds(undefined)
    ;(async () => {
      try {
        const res = await fetch(`${network.horizonUrl}/accounts/${accountAddress}`)
        if (res.status === 404) {
          // The spending account is not on the network yet: it holds nothing.
          if (!cancelled) {
            setDepositBalance({ status: 'ready', raw: '0' })
            setFunds(null)
          }
          return
        }
        if (!res.ok) throw new Error(`Horizon answered ${res.status}`)
        const data = await res.json()
        if (!cancelled && mainnet) setFunds(spendingFundsOf(data))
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
    setOpen(yieldIsOpen(network.name))

    const signerSecret =
      walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
    const signerPublic = walletLocal.getItem('veil_signer_public_key')

    if (!signerSecret && !signerPublic) {
      setStep('no-key')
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
    setLending(await readLending(addr))
    setLoadingPools(false)
  }

  /** The link that filled the form in. It does so once: the pools are read again after every transaction. */
  const filledFrom = useRef<string | null>(null)
  useEffect(() => {
    const link = searchParams.toString()
    const prefill = parseInvestPrefill(`?${link}`)
    if (!prefill || filledFrom.current === link || pools.length === 0 || !yieldIsOpen(network.name)) return
    if (mainnet && prefill.issuer !== MAINNET_USDC.issuer) return
    const assetContract = new Asset(prefill.asset, prefill.issuer).contractId(network.networkPassphrase)
    const pool = pools.find((candidate) => !candidate.takeOutOnly && candidate.assets.includes(assetContract))
    if (!pool) return
    filledFrom.current = link
    setSelectedPool(pool)
    setSelectedAssetContract(assetContract)
    setDepositAmount(prefill.amount)
    setStep('deposit-form')
  }, [pools, searchParams])

  /** Shows why a transaction did not finish. One the network did not confirm may have gone through: it is linked, never called failed. */
  function showError(err: unknown) {
    const waiting = err instanceof UnconfirmedTransactionError
    setUnconfirmed(waiting)
    setTxHash(waiting ? err.hash : null)
    setErrorMsg(
      waiting
        ? 'The network did not confirm it, so it may still have gone through. Look at the transaction before you try again.'
        : err instanceof Error ? err.message : String(err),
    )
    setStep('error')
    if (waiting && accountAddress) void loadData(accountAddress)
  }

  /** Signs and sends on testnet, or out of a mainnet pool Yield does not list. The record is not known until the network answers. */
  async function sendRecorded(xdr: string, signerSecret: string, poolId: string, asset: string, record: () => void): Promise<string> {
    let putBack: (() => void) | undefined
    try {
      const hash = await signAndSubmitSorobanXdr({
        xdr,
        signerSecret,
        rpcUrl: network.rpcUrl,
        networkPassphrase: network.networkPassphrase,
        onSending: () => { putBack = doubtRecord(accountAddress!, poolId, asset) },
      })
      putBack?.()
      record()
      return hash
    } catch (err) {
      if (!(err instanceof UnconfirmedTransactionError)) putBack?.()
      throw err
    }
  }

  // ── Deposit ──
  async function handleDeposit() {
    if (!selectedPool || !accountAddress || !depositAmount) return
    beginTx()
    const link = takeLinkOut()
    setStep('depositing')
    setErrorMsg(null)
    setDoneNote(null)
    try {
      if (mainnet) {
        // Yield's own path: the switch, the limits, the pool, the XLM and the transaction are checked there.
        const amount = parseUnits(depositAmount)
        if (amount === null) throw new Error('Enter an amount, with up to 7 decimals.')
        const put = await putIn({ kind: 'pool', id: selectedPool.id, asset: MAINNET_USDC.contract }, amount)
        link.spent()
        setTxHash(put.hash)
        setStep('deposit-done')
        void loadData(accountAddress)
        return
      }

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

      const before = positions.find((p) => p.poolId === selectedPool.id && p.asset === assetContract)
      // Not read is not nothing: what went in before is then not known.
      const heldBefore = unread.some((pool) => pool.id === selectedPool.id) ? 1n : BigInt(before?.deposited ?? '0')
      const hash = await sendRecorded(xdr, signerSecret, selectedPool.id, assetContract, () =>
        recordDeposit(accountAddress, selectedPool.id, assetContract, amountInStroops, heldBefore),
      )
      link.spent()
      setTxHash(hash)
      setStep('deposit-done')
      // Refresh positions
      loadData(accountAddress)
    } catch (err: unknown) {
      // It may have gone in. Any other failure put nothing in.
      if (err instanceof UnconfirmedTransactionError) link.spent()
      // Return to the deposit form untouched; no deposit was submitted.
      if (isPasskeyCancellation(err)) {
        setErrorMsg(null)
        setStep('deposit-form')
        return
      }
      const msg = err instanceof Error ? err.message.toLowerCase() : ''
      const full = !mainnet && !(err instanceof UnconfirmedTransactionError) && (msg.includes('utilization') || msg.includes('cap'))
      showError(full ? new Error('Pool is at capacity — deposits temporarily unavailable.') : err)
    } finally {
      endTx()
      link.release()
    }
  }

  // ── Withdraw ──
  async function handleWithdraw() {
    if (!selectedPosition || !accountAddress) return
    beginTx()
    setStep('withdrawing')
    setErrorMsg(null)
    setDoneNote(null)
    try {
      const place = { kind: 'pool' as const, id: selectedPosition.poolId, asset: selectedPosition.asset }
      if (mainnet && listedPlace(place, 'mainnet')) {
        const out = await takeOutAll(place)
        setTxHash(out.hash)
        setDoneNote(
          [
            out.left ? `${formatUnits(out.left)} USDC stays in ${poolName(place.id)}, earning, because the pool had no more free. Take it out as borrowers repay.` : '',
            out.trustlineHash ? 'It took two transactions: the first lets your spending account hold USDC, which locks 0.5 XLM.' : '',
          ].filter(Boolean).join(' ') || null,
        )
        setStep('withdraw-done')
        void loadData(accountAddress)
        return
      }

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

      const hash = await sendRecorded(xdr, signerSecret, selectedPosition.poolId, selectedPosition.asset, () => {
        if (withdrawPart !== null) recordWithdrawn(accountAddress, selectedPosition.poolId, selectedPosition.asset, withdrawPart)
        else recordWithdrawnAll(accountAddress, selectedPosition.poolId, selectedPosition.asset)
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
      showError(err)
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

  // ── On mainnet, what is said, and what stops a deposit, before the button ──
  const typed = parseUnits(depositAmount)
  const limits = depositLimits(network.name)
  const unfinished = mainnet && accountAddress && selectedPool ? halfMoveOf(accountAddress, 'mainnet') : null
  const depositStop =
    !mainnet || !limits || !selectedPool
      ? null
      : unfinished?.to.id === selectedPool.id
        ? 'Your last move on Yield is not finished. Settle it there first.'
        : (refusedBy(selectedPool) ?? depositProblem(depositAmount, funds === null ? 0n : funds?.usdc, limits))
  const usdcIn = (id: string) => ({ kind: 'pool' as const, id, asset: MAINNET_USDC.contract })
  const depositFee = useFee(
    'put', mainnet && selectedPool ? usdcIn(selectedPool.id) : null, accountAddress, typed,
    step === 'deposit-form' && open && typed !== null && depositStop === null,
  )
  const xlm = xlmNeeded('put', depositFee, funds)
  const withdrawListed = mainnet && selectedPosition !== null && listedPlace(usdcIn(selectedPosition.poolId), 'mainnet') !== null && selectedPosition.asset === MAINNET_USDC.contract
  const withdrawFee = useFee(
    'out', withdrawListed && selectedPosition ? usdcIn(selectedPosition.poolId) : null, accountAddress, null, step === 'withdraw-form',
  )
  const cannotDeposit = mainnet
    ? !open || typed === null || depositStop !== null || xlm.short
    : !depositAmount || parseFloat(depositAmount) <= 0 || overBalance || !selectedPool || refusedBy(selectedPool) !== null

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

        <div className="vw-earn">
        <div className="vw-split">
          {/* First in page order, so on a phone the disclosures and the best
              rate come before the pools, as in the mobile app. On a wide screen
              it is the right-hand column. */}
          <aside className="vw-split__side">
            {step === 'pools' && open && bestReserve && (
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
              <a href={BLEND_DOCS.lending} target="_blank" rel="noopener noreferrer" className="vw-earn-disclosure__link">
                How lending on Blend works
                <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
              </a>
              <a href={BLEND_DOCS.risks} target="_blank" rel="noopener noreferrer" className="vw-earn-disclosure__link">
                Its risks, in Blend’s words
                <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
              </a>
            </div>
          </aside>

          <div className="vw-split__main">
            {/* ── A pool that did not answer: what is there is not known, never nothing ── */}
            {step === 'pools' && !loadingPools && unread.length > 0 && (
              <section className="vw-panel vw-earn-card" role="alert">
                <div className="vw-label">{unread.map((pool) => pool.name).join(' and ')} could not be read</div>
                <p className="vw-earn-empty">
                  What you have there is not known just now, so it is not shown. That does not mean it is gone.
                </p>
                <button type="button" className="vw-pill vw-earn-again" onClick={() => accountAddress && loadData(accountAddress)}>
                  Try again
                </button>
              </section>
            )}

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
                    <p key={pool.id} className="vw-earn-note">{oldPoolNote(pool, positions, depositPools, open)}</p>
                  ))}
              </section>
            )}

            {/* ── Pools ── */}
            {step === 'pools' && (
              loadingPools ? (
                <div className="vw-panel vw-earn-card">
                  <PendingRows count={2} className="vw-assetline" icon={38} />
                </div>
              ) : depositPools.length === 0 && unread.length > 0 ? null : depositPools.length === 0 ? (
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
                    {mainnet ? <Refusal text={refusedBy(pool)} /> : <PoolStatusNotice status={pool.status} />}
                    {!open && (
                      <>
                        <p className="vw-earn-empty">{CLOSED}</p>
                        <TryTestnet />
                      </>
                    )}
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
                        {open && (
                          <button
                            type="button"
                            className="vw-pill"
                            disabled={refusedBy(pool) !== null}
                            aria-label={`Deposit ${reserve.code ?? 'this asset'} in the ${pool.name} pool`}
                            onClick={() => { setSelectedPool(pool); setSelectedAssetContract(reserve.asset); setStep('deposit-form') }}
                          >
                            Deposit
                          </button>
                        )}
                      </div>
                    ))}
                  </section>
                ))
              )
            )}

            {/* ── Backstop entry point (distinct from lending pools list; no rate rendered) ── */}
            {step === 'pools' && (
              <section className="vw-panel vw-earn-card" aria-label="Backstop" data-testid="earn-backstop-card">
                <div className="vw-earn-card__head">
                  <div className="vw-label">Backstop · Pool insurance</div>
                  <span className="vw-earn-backstop__badge">{BACKSTOP_DISCLOSURE_COPY.BADGE}</span>
                </div>
                <p className="vw-earn-empty">
                  {BACKSTOP_DISCLOSURE_COPY.INSURING_POOL} {BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE}
                </p>
                <p className="vw-earn-note vw-earn-backstop__warning">
                  {BACKSTOP_DISCLOSURE_COPY.NOT_SAVINGS_OR_DEPOSIT}
                </p>
                <p className="vw-earn-note">Backstop deposits are not open in Veil yet.</p>
              </section>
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
                          {overBalance && !mainnet ? 'More than your spending account holds · ' : ''}
                          {formatTokenAmount(depositBalance.raw)} {selectedReserve?.code ?? ''} available
                        </span>
                        <button
                          type="button"
                          className="vw-swapleg__max"
                          onClick={() => setDepositAmount(limits && Number(depositBalance.raw) > Number(limits.most) / 1e7 ? formatUnits(limits.most) : trimAmount(depositBalance.raw))}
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
                  <p className="vw-earn-note">Withdrawals go back to your spending account.</p>
                  {gettingItBack(selectedPool.usdc).map((sentence) => (
                    <p key={sentence} className="vw-earn-note">{sentence}</p>
                  ))}
                  {mainnet && limits && (
                    <p className="vw-earn-note">
                      {formatUnits(limits.least)} to {formatUnits(limits.most)} USDC at a time while it is new. One transaction,
                      approved with your passkey. Network fee: {feeWords(depositFee)}. {xlm.words}
                    </p>
                  )}
                </div>
                {mainnet && spendingKeyOnlyHere() && <Refusal text={keyOnlyHereText()} />}
                {mainnet ? (
                  <Refusal text={depositStop}>
                    {unfinished && (
                      <Link href="/yield" className="vw-earn-disclosure__link">Open Yield</Link>
                    )}
                  </Refusal>
                ) : (
                  <PoolStatusNotice status={selectedPool.status} />
                )}
                {noPasskey && <Refusal text={NO_PASSKEY_HERE} />}
                <button
                  className="btn-gold"
                  onClick={handleDeposit}
                  disabled={cannotDeposit || noPasskey}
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
                  {mainnet && (
                    <p className="vw-earn-note">
                      {withdrawalWords(funds, withdrawFee).join(' ')} Network fee: {feeWords(withdrawFee, funds && !funds.canHold ? 2n : 1n)}.
                    </p>
                  )}
                </div>
                {noPasskey && <Refusal text={NO_PASSKEY_HERE} />}
                <button className="btn-gold" onClick={handleWithdraw} disabled={noPasskey || (withdrawPart === 0n && !withdrawListed)}>
                  {withdrawPart === null ? 'Withdraw all' : withdrawPart === 0n ? 'Try to withdraw' : `Withdraw ${formatTokenAmount(Number(withdrawPart) / 1e7)}`}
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
                {doneNote && <p className="vw-earn-note">{doneNote}</p>}
                {txHash && (
                  <p className="font-mono text-[12px] text-faint break-all">{txHash.slice(0, 20)}…</p>
                )}
                <button className="btn-gold" onClick={() => { setStep('pools'); setTxHash(null) }}>
                  Back to Earn
                </button>
              </div>
            )}

            {/* ── No spending key on this device: nothing was read or sent, and Home sets one up ── */}
            {step === 'no-key' && (
              <div className="vw-panel vw-earn-card vw-earn-state">
                <p style={{ fontWeight: 600 }}>This device does not have your spending key</p>
                <p className="vw-earn-note" style={{ marginTop: 0 }}>Earn works from your spending account. Set up its key on Home first.</p>
                <button className="btn-gold" onClick={() => router.push('/dashboard')}>
                  Go to Home
                </button>
              </div>
            )}

            {/* ── Error ── */}
            {step === 'error' && (
              <div className="vw-panel vw-earn-card vw-earn-state">
                <p style={{ fontWeight: 600 }}>{unconfirmed ? 'Not confirmed yet' : 'It did not go through'}</p>
                <p className="vw-earn-note" style={{ marginTop: 0 }}>{errorMsg}</p>
                {unconfirmed && txHash && (
                  <a href={explorer('tx', txHash)} target="_blank" rel="noopener noreferrer" className="vw-earn-disclosure__link" style={{ alignSelf: 'center' }}>
                    See the transaction
                    <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
                  </a>
                )}
                <button className="btn-ghost" onClick={() => { setStep('pools'); setTxHash(null) }}>
                  {unconfirmed ? 'Back to Earn' : 'Try again'}
                </button>
              </div>
            )}
          </div>
        </div>
        </div>
      </main>
    </div>
  )
}

/** What to read before a deposit on mainnet, or why none can be made now, in the words Yield uses. */
function Refusal({ text, children }: { text: string | null; children?: ReactNode }) {
  if (!text) return null
  return (
    <div role="alert" className="vw-earn-refusal">
      {text} {children}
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
