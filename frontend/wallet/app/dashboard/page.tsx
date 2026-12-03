'use client'
import { isNonSafariIOS } from '@/lib/iosBrowser'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { buildSignAuthEntry, getFeePayerKeypair } from '@/lib/passkeySigner'

export const dynamic = 'force-dynamic'

import { inclusionFee } from '@/lib/fees'
import { Suspense, useEffect, useMemo, useRef, useCallback, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Horizon, Keypair, rpc as SorobanRpc, Contract, Account,
  TransactionBuilder, BASE_FEE, Networks, Asset, nativeToScVal, scValToNative,
} from '@stellar/stellar-sdk'
const Server = Horizon.Server
import { ConnectDAppModal } from '@/components/ConnectDAppModal'
import { WalletConnectApprovalModal } from '@/components/WalletConnectApprovalModal'
import { DepositModal } from '@/components/DepositModal'
import { TxDetailSheet, type TxRecord } from '@/components/TxDetailSheet'
import { PrivateBalanceCard } from '@/components/PrivateBalanceCard'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { usePrivacyRecoveryNotice } from '@/hooks/usePrivacyRecoveryNotice'
import { ensureFeePayer, isFeePayerPrfDowngrade, getFeePayerDiagnostics } from '@/lib/feePayer'
import { fetchPrices } from '@/lib/fetchPrice'
import { calculateAccountReserve, type AccountReserveBreakdown } from '@/lib/reserves'
import { change24h, historyKey, isComparableTotal, readHistory, recordSnapshot, writeHistory } from '@/lib/balanceHistory'
import { buildFriendbotUrl, getNativeAssetContractId, getNetwork, getNetworkName, walletConfig } from '@/lib/network'
import { isMultisigAvailable } from '@/lib/multisigConfig'
import { sweepContractBalance } from '@/lib/sweepContractBalance'
import { derToRawSignature, hexToUint8Array } from '@veil/utils'
import { useInvisibleWallet, type WebAuthnSignature } from '@veil/sdk'
import { ensureWalletDeployed } from '@/lib/walletDeployment'
import { getDueSchedules, updateSchedule, advanceNextRun, type PaymentSchedule } from '@/lib/schedules'
import { Amount, Row, TokenIcon } from '@/components/ui/primitives'
import { formatFiat, hydrateCurrency, useCurrency } from '@/lib/currency'
import { useActivityFeed, initActivityFeed, hydrateActivityFeed, appendActivityFeed } from '@/lib/activityFeed'
import { mapOperations, mergeHistory, HISTORY_MAX_ROWS, HISTORY_PAGE_SIZE, type HorizonOperation } from '@/lib/walletHistory'
import { assetFromContractId, dedupeSecondarySources, formatStroops, loadContractSacActivity } from '@/lib/sacActivity'
import { loadBlendPositions, type BlendPosition } from '@/lib/blend'
import { KNOWN_SAC_CONTRACT_IDS, getAssetIssuer } from '@/lib/assets'
import { buildPortfolio } from '@/lib/portfolio'
import { PortfolioSummary } from '@/components/PortfolioSummary'
import {
  collectLpPriceTargets,
  fetchHorizonLiquidityPool,
  filterPlainAssetBalances,
  parseLpShares,
  resolveLpPositions,
  type HorizonBalanceEntry,
  type PoolLookupEntry,
} from '@/lib/lpPositions'

const network = getNetwork()

// ── Types ─────────────────────────────────────────────────────────────────────

import type { WalletAsset } from '@/lib/walletTypes'
import { mergeAssetBalances, readContractAssetBalances } from '@/lib/contractAssets'
import { movableWalletAssets, type IssuedWalletAsset } from '@/lib/moveFromWallet'
import { moveAssetToSpending } from '@/lib/moveToSpending'

// ── Shared types ─────────────────────────────────────────────────────────────

type WraithTransfer = {
  id: number; eventType: string; fromAddress: string | null
  toAddress: string | null; amount: string; ledger: number
  ledgerClosedAt: string; txHash: string; contractId: string
}

type WraithPage = { transfers: WraithTransfer[], next_cursor?: string | null }

// ── Module-level cache ────────────────────────────────────────────────────────
// Survives component unmount/remount within the SPA so navigating away and
// back doesn't flash the skeleton state. Cleared on hard refresh (intentional).
// Refetch still happens in the background to keep data fresh.
// cachedPricesTimestamp travels with cachedPrices: a cached quote must present
// itself with the time it was actually fetched, not the time it is rendered.
let cachedAssets:      WalletAsset[]                 | null = null
let cachedContractXlm: number                        | null = null
let cachedPrices:      Record<string, number | null>        = {}
let cachedPricesTimestamp: number | null = null

// ── Dashboard page ────────────────────────────────────────────────────────────
function DashboardPageContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  useInactivityLock()
  const wallet = useInvisibleWallet(walletConfig)

  const [walletAddress, setWalletAddress] = useState<string | null>(null)
  const [assets, setAssets]               = useState<WalletAsset[]>(() => cachedAssets ?? [])
  const [reserveInfo, setReserveInfo]     = useState<AccountReserveBreakdown | null>(null)
  const transactions                      = useActivityFeed()
  const [selectedTx, setSelectedTx]       = useState<TxRecord | null>(null)
  const [txFilter, setTxFilter]           = useState<'all' | 'transfers' | 'swaps'>('all')
  const [loading, setLoading]             = useState(cachedAssets === null)
  const [prices, setPrices]               = useState<Record<string, number | null>>(() => cachedPrices)
  // Seeded from the price cache, never Date.now(): the timestamp belongs to
  // the moment the cached prices were collected.
  const [pricesTimestamp, setPricesTimestamp] = useState<number>(() => cachedPricesTimestamp ?? 0)
  const [blendPositions, setBlendPositions]   = useState<BlendPosition[]>([])
  const [lpBalances, setLpBalances]           = useState<HorizonBalanceEntry[]>([])
  const [lpPoolsById, setLpPoolsById]         = useState<Record<string, PoolLookupEntry>>({})
  const lpFetchGenRef                         = useRef(0)
  const [isFunding, setIsFunding]         = useState(false)
  const [fundingError, setFundingError]   = useState<string | null>(null)
  const [copied, setCopied]               = useState(false)
  const [hasFeePayerKey, setHasFeePayerKey] = useState(true)
  const [agentBadge, setAgentBadge]         = useState(false)
  const [contractXlm, setContractXlm]       = useState(() => cachedContractXlm ?? 0)
  const [isSweeping, setIsSweeping]         = useState(false)
  const [sweepError, setSweepError]         = useState<string | null>(null)
  const [sweepDismissed, setSweepDismissed] = useState(false)
  // Issued assets (USDC…) sitting in the wallet contract, which the web Send,
  // Swap and Pay screens cannot spend until they are moved.
  const [walletHeld, setWalletHeld]         = useState<IssuedWalletAsset[]>([])
  const [movingAsset, setMovingAsset]       = useState<string | null>(null)
  const [moveError, setMoveError]           = useState<string | null>(null)
  const [moveDismissed, setMoveDismissed]   = useState(false)
  const [showConnectDapp, setShowConnectDapp] = useState(false)
  const [connectToast, setConnectToast] = useState<string | null>(null)
  const [sep24Modal, setSep24Modal] = useState<'deposit' | 'withdraw' | null>(null)
  const [wraithInCursor, setWraithInCursor]   = useState<string | null>(null)
  const [wraithOutCursor, setWraithOutCursor] = useState<string | null>(null)
  const [hasMorePages, setHasMorePages]       = useState(false)
  const [isLoadingMore, setIsLoadingMore]     = useState(false)
  const [activityLoadError, setActivityLoadError] = useState(false)
  // PRF downgrade: surfaced as a dismissible banner (issue #629).
  const [prfDowngradeDismissed, setPrfDowngradeDismissed] = useState(false)
  const [showPrfDowngrade, setShowPrfDowngrade]           = useState(false)
  // Only used to pick a sentence in the banner below — never to decide whether
  // to attempt PRF, which is always attempted and judged on its real outcome.
  const [suggestSafari, setSuggestSafari]                 = useState(false)
  // #711: true when this wallet's privacy keys cannot be re-derived from a
  // passkey elsewhere — the private-balance card warns before anything shields.
  const privacyRecoveryUnsupported = usePrivacyRecoveryNotice()

  // Shoulder-surfing guard. Persisted, but read after mount so the server and
  // client render the same first paint.
  const [hideAmounts, setHideAmounts] = useState(false)
  const hideLoaded = useRef(false)
  useEffect(() => {
    try { setHideAmounts(localStorage.getItem('veil_hide_amounts') === '1') } catch { /* blocked storage */ }
    hideLoaded.current = true
  }, [])
  useEffect(() => {
    if (!hideLoaded.current) return
    try { localStorage.setItem('veil_hide_amounts', hideAmounts ? '1' : '0') } catch { /* blocked storage */ }
  }, [hideAmounts])

  // Time-of-day greeting is resolved after mount: the server's clock and the
  // viewer's are not the same, and a mismatch breaks hydration.
  const [greeting, setGreeting] = useState('Welcome back')
  useEffect(() => {
    const h = new Date().getHours()
    setGreeting(h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening')
  }, [])

  const priceOf = useCallback(
    (a: { code: string; issuer?: string | null }) =>
      prices[a.issuer ? `${a.code}:${a.issuer}` : a.code] ?? null,
    [prices],
  )

  // Balances are priced in USD upstream; this renders them in whichever
  // currency the user picked (naira by default for the launch market).
  const { code: currencyCode, rate: fxRate } = useCurrency()
  useEffect(() => { hydrateCurrency() }, [])
  const usd = (n: number) => formatFiat(n, currencyCode, fxRate)

  // Priced-asset totals feed the 24h-change history only; the number the user
  // sees is the portfolio card's total, computed once below (#740: one source).
  const pricedAssets = assets.filter((a) => priceOf(a) != null)
  const totalUsd = pricedAssets.reduce(
    (sum, a) => sum + parseFloat(a.balance) * (priceOf(a) as number),
    0,
  )

  // 24h change on the total. Recorded locally rather than fetched: Lens serves
  // a spot price and nothing historical, so this is the change in what the
  // wallet is worth. Null — and so hidden — until a snapshot is a day old.
  const [dayChange, setDayChange] = useState<number | null>(null)
  useEffect(() => {
    // A partial total is not comparable with a full one, and recording it would
    // report a price-feed outage as a loss. Drop the chip entirely until every
    // asset is priced rather than showing a number nobody can act on.
    if (!walletAddress || !isComparableTotal(assets.length, pricedAssets.length)) {
      setDayChange(null)
      return
    }
    const key = historyKey(getNetworkName(), walletAddress)
    const now = Date.now()
    const history = recordSnapshot(readHistory(key), totalUsd, now)
    writeHistory(key, history)
    setDayChange(change24h(history, totalUsd, now))
  }, [walletAddress, totalUsd, assets.length, pricedAssets.length])

  // Resolve the verified registry's SAC contract IDs to their price keys once,
  // so Blend positions priced by contract ID can share the wallet's price map.
  // Merged under the fetched keys — fetched code:issuer entries win, and the
  // SAC fallback only fills the gaps (#740: lending positions were unpriced).
  const contractKeys = useMemo(() => {
    const merged: Record<string, string> = {}
    for (const [code, sac] of Object.entries(KNOWN_SAC_CONTRACT_IDS[getNetworkName()])) {
      const issuer = getAssetIssuer(code, getNetworkName())
      if (issuer) merged[sac] = `${code}:${issuer}`
    }
    for (const key of Object.keys(prices)) {
      merged[key] = key
    }
    return merged
  }, [prices])

  const lpPositions = useMemo(
    () => resolveLpPositions(lpBalances, lpPoolsById, prices, getNetworkName()),
    [lpBalances, lpPoolsById, prices],
  )

  // The portfolio is built once per (assets, positions, lpPositions, prices, contractKeys)
  // change, not inline in JSX — building it there re-sorted on every render.
  const portfolio = useMemo(
    () => buildPortfolio(assets, blendPositions, prices, pricesTimestamp, { contractKeys, lpPositions }),
    [assets, blendPositions, prices, pricesTimestamp, contractKeys, lpPositions],
  )

  const recent = transactions.slice(0, 4)

  const [multisigAvailable, setMultisigAvailable] = useState(false)

  const horizonNextRef = useRef<(() => Promise<any>) | null>(null)

  useEffect(() => {
    const stored = walletSession.getItem('invisible_wallet_address')
    if (!stored) { router.replace('/lock'); return }
    setWalletAddress(stored)

    // The chip is the main way into /multisig, and that route is gated on
    // networks where the contract is not installed (#672) — so offering the
    // chip there would just bounce the user straight back here. Resolved after
    // mount because the active network lives in localStorage.
    setMultisigAvailable(isMultisigAvailable())

    // Establish the fee-payer for this session (idempotent, fire-and-forget).
    // PRF wallets keep the seed in sessionStorage only — never copied to
    // localStorage — so the lock protects it at rest (ADR 0003, C3).
    void ensureFeePayer(undefined, { passive: true }).then(() => {
      // After the fee-payer is established, check whether a silent PRF→legacy
      // downgrade occurred (issue #629). Show a banner if so.
      setShowPrfDowngrade(isFeePayerPrfDowngrade(getFeePayerDiagnostics()))
      setSuggestSafari(isNonSafariIOS())
    })
  }, [router])

  const fetchData = useCallback(async () => {
    if (!walletAddress) return   // keep loading=true until address is ready
    if (cachedAssets === null) setLoading(true)
    horizonNextRef.current = null
    setWraithInCursor(null)
    setWraithOutCursor(null)
    setHasMorePages(false)

    const horizonServer = new Server(network.horizonUrl)
    const rpcServer     = new SorobanRpc.Server(network.rpcUrl)

    // ── 1. Wallet contract (C...) XLM balance via native SAC ────────────────
    // This is the canonical on-chain balance — survives cache clears and
    // cross-device recovery because it reads directly from the ledger.
    let contractXlm = 0
    try {
      const sacAddress  = getNativeAssetContractId()
      const sacContract = new Contract(sacAddress)
      const dummyKp     = Keypair.random()
      const dummyAcct   = new Account(dummyKp.publicKey(), '0')
      const balanceTx   = new TransactionBuilder(dummyAcct, {
        fee: inclusionFee(), networkPassphrase: network.networkPassphrase,
      })
        .addOperation(sacContract.call('balance', nativeToScVal(walletAddress, { type: 'address' })))
        .setTimeout(30)
        .build()

      const sim = await rpcServer.simulateTransaction(balanceTx)
      if (!SorobanRpc.Api.isSimulationError(sim)) {
        const result = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result
        if (result) {
          const stroops = scValToNative(result.retval) as bigint
          contractXlm  = Number(stroops) / 10_000_000
        }
      }
    } catch { /* contract has no balance entry yet */ }

    cachedContractXlm = contractXlm
    setContractXlm(contractXlm)

    // ── 2. Fee-payer G... balance (holds the testnet faucet XLM) ────────────
    const signerSecret    = walletSession.getItem('veil_signer_secret')
    const signerPublicKey = signerSecret
      ? Keypair.fromSecret(signerSecret).publicKey()
      : (walletLocal.getItem('veil_signer_public_key') || null)

    // Track whether fee-payer exists so we can show a recovery banner
    setHasFeePayerKey(!!signerPublicKey)

    let feePayerXlm = 0
    let otherAssets: WalletAsset[] = []
    let txRecords: TxRecord[] = []
    let rawBalances: HorizonBalanceEntry[] = []

    if (signerPublicKey) {
      try {
        const account = await horizonServer.loadAccount(signerPublicKey)
        rawBalances   = account.balances as unknown as HorizonBalanceEntry[]
        const native  = rawBalances.find((b) => b.asset_type === 'native')
        feePayerXlm   = native ? parseFloat(native.balance) : 0
        const rInfo   = calculateAccountReserve(account as any)
        setReserveInfo(rInfo)

        // Plain non-XLM asset balances only — LP shares are strictly excluded
        // so an LP position is never summed into a plain asset balance.
        otherAssets = filterPlainAssetBalances(rawBalances)
          .filter(b => b.asset_type !== 'native' && parseFloat(b.balance) > 0)
          .map(b => ({ code: b.asset_code as string, issuer: b.asset_issuer ?? null, balance: b.balance }))

        // Resolve held AMM LP positions in the background (with a per-pool
        // timeout) so a slow Horizon never stalls transaction history or the
        // rest of the dashboard. Only update lpBalances when held LP shares
        // actually change so users with no LP shares never re-trigger pricing.
        const heldShares = parseLpShares(rawBalances)
        const nextLpEntries: HorizonBalanceEntry[] = heldShares.map((s) => ({
          asset_type: 'liquidity_pool_shares',
          liquidity_pool_id: s.poolId,
          balance: s.shares,
        }))
        setLpBalances((prev) => {
          if (
            prev.length === nextLpEntries.length &&
            prev.every(
              (item, idx) =>
                item.liquidity_pool_id === nextLpEntries[idx].liquidity_pool_id &&
                item.balance === nextLpEntries[idx].balance,
            )
          ) {
            return prev
          }
          return nextLpEntries
        })

        const gen = ++lpFetchGenRef.current
        if (heldShares.length > 0) {
          void Promise.all(
            heldShares.map(async (share) => [
              share.poolId,
              await fetchHorizonLiquidityPool(network.horizonUrl, share.poolId),
            ] as const),
          ).then((poolEntries) => {
            if (lpFetchGenRef.current !== gen) return
            setLpPoolsById(Object.fromEntries(poolEntries))
          })
        } else {
          setLpPoolsById((prev) => (Object.keys(prev).length === 0 ? prev : {}))
        }

        // Transaction history. Operations, not payments: the payments feed
        // leaves out contract calls, so cash-outs and anything else the wallet
        // contract did never showed here. See lib/walletHistory.ts.
        const operationsPage = await horizonServer
          .operations()
          .forAccount(signerPublicKey)
          .limit(HISTORY_PAGE_SIZE)
          .order('desc')
          .call()

        horizonNextRef.current = operationsPage.records.length >= HISTORY_PAGE_SIZE ? operationsPage.next : null
        txRecords = mapOperations(
          operationsPage.records as unknown as HorizonOperation[],
          [signerPublicKey, walletAddress],
        )
      } catch { /* not yet funded */ }
    }

    // ── 3. SAC transfer events + Wraith indexer ─────────────────────────────
    const activeNetwork = getNetworkName()
    const sacAddresses = signerPublicKey ? [walletAddress, signerPublicKey] : [walletAddress]
    const sacPromise = loadContractSacActivity(sacAddresses, HISTORY_MAX_ROWS, {
      server: rpcServer,
      network: activeNetwork,
    })

    const wraithUrl = process.env.NEXT_PUBLIC_WRAITH_URL
    let localInCursor: string | null = null
    let localOutCursor: string | null = null
    let wraithRecords: TxRecord[] = []
    if (wraithUrl) {
      try {
        // Incoming: to wallet C... address
        // Outgoing: from fee-payer G... address (sends go from fee-payer, not contract)
        const feePayerAddr = signerPublicKey || walletAddress
        const netParam = `network=${encodeURIComponent(activeNetwork)}`
        const [inRes, outRes] = await Promise.all([
          fetch(`${wraithUrl}/transfers/incoming/${walletAddress}?limit=20&${netParam}`),
          fetch(`${wraithUrl}/transfers/outgoing/${feePayerAddr}?limit=20&${netParam}`),
        ])
        const inData  = inRes.ok  ? await inRes.json()  as WraithPage : { transfers: [] as WraithTransfer[], next_cursor: null }
        const outData = outRes.ok ? await outRes.json() as WraithPage : { transfers: [] as WraithTransfer[], next_cursor: null }
        localInCursor  = inData.next_cursor  ?? null
        localOutCursor = outData.next_cursor ?? null
        setWraithInCursor(localInCursor)
        setWraithOutCursor(localOutCursor)

        wraithRecords = [
          ...inData.transfers.map(t => ({
            id:           `w-${t.id}`,
            type:         'received' as const,
            amount:       formatStroops(t.amount),
            asset:        assetFromContractId(t.contractId, activeNetwork),
            counterparty: t.fromAddress ?? 'unknown',
            timestamp:    Math.floor(new Date(t.ledgerClosedAt).getTime() / 1000),
            hash:         t.txHash,
          })),
          ...outData.transfers.map(t => ({
            id:           `w-${t.id}`,
            type:         'sent' as const,
            amount:       formatStroops(t.amount),
            asset:        assetFromContractId(t.contractId, activeNetwork),
            counterparty: t.toAddress ?? 'unknown',
            timestamp:    Math.floor(new Date(t.ledgerClosedAt).getTime() / 1000),
            hash:         t.txHash,
          })),
        ]
      } catch { /* Wraith offline — fall back to Horizon + RPC events */ }
    }

    const sacResult = await sacPromise
    const secondaryRecords = dedupeSecondarySources(sacResult.records, wraithRecords)
    // Join Horizon with RPC events and indexer rows. Horizon wins on shared tx
    // hashes; a payment and its fee in Horizon keep their own ids.
    txRecords = mergeHistory(txRecords, secondaryRecords).slice(0, HISTORY_MAX_ROWS)
    setActivityLoadError(sacResult.failed)

    // ── 4. Check for new incoming transfers → agent notification badge ─────
    const lastVisit = parseInt(localStorage.getItem('veil_agent_last_visit') ?? '0', 10)
    const newIncoming = txRecords.filter(
      tx => tx.type === 'received' && tx.timestamp * 1000 > lastVisit,
    )
    if (newIncoming.length > 0) {
      const latest = newIncoming[0]
      localStorage.setItem('veil_agent_notification', JSON.stringify({
        amount: parseFloat(latest.amount).toFixed(2),
        asset: latest.asset,
        from: latest.counterparty,
        timestamp: latest.timestamp,
      }))
      setAgentBadge(true)
    } else {
      // Check if a stale notification exists
      setAgentBadge(!!localStorage.getItem('veil_agent_notification'))
    }

    // ── 5. Combine and display ───────────────────────────────────────────────
    // XLM was already summed across the contract and the fee-payer; every
    // other asset came from the fee-payer alone. So USDC sitting in the wallet
    // contract was invisible, and a wallet could show plenty while the
    // contract that actually spends it held nothing — which is exactly what
    // happened the first time somebody tried to buy a name.
    const contractAssets = await readContractAssetBalances(walletAddress, otherAssets)
    setWalletHeld(movableWalletAssets(contractAssets))
    const totalXlm = (contractXlm + feePayerXlm).toFixed(7)
    const finalAssets: WalletAsset[] = [
      { code: 'XLM', issuer: null, balance: totalXlm },
      ...mergeAssetBalances(otherAssets, contractAssets),
    ]
    cachedAssets = finalAssets
    setAssets(finalAssets)
    // Seed the live feed with history and start streaming from now.
    // hydrateActivityFeed notifies all subscribers (including useActivityFeed),
    // so no separate setTransactions call is needed.
    hydrateActivityFeed(txRecords)
    if (signerPublicKey) initActivityFeed(signerPublicKey)

    setHasMorePages(horizonNextRef.current !== null || localInCursor !== null || localOutCursor !== null)
    setLoading(false)
  }, [walletAddress])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  useEffect(() => {
    if (!connectToast) return
    const timer = setTimeout(() => setConnectToast(null), 2500)
    return () => clearTimeout(timer)
  }, [connectToast])

  // Re-fetch when user navigates back to this tab/page (e.g. after sending)
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') fetchData() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [fetchData])

  const handleLoadMore = useCallback(async () => {
    if (!walletAddress) return
    setIsLoadingMore(true)
    try {
      const signerSecret    = walletSession.getItem('veil_signer_secret')
      const signerPublicKey = signerSecret
        ? Keypair.fromSecret(signerSecret).publicKey()
        : (walletLocal.getItem('veil_signer_public_key') || '')

      const additionalRecords: import('@/components/TxDetailSheet').TxRecord[] = []

      if (horizonNextRef.current) {
        try {
          const page = await horizonNextRef.current()
          additionalRecords.push(
            ...mapOperations(page.records as unknown as HorizonOperation[], [signerPublicKey, walletAddress]),
          )
          horizonNextRef.current = page.records.length >= HISTORY_PAGE_SIZE ? page.next : null
        } catch { /* Horizon unavailable */ }
      }

      const wraithUrl = process.env.NEXT_PUBLIC_WRAITH_URL
      let newInCursor: string | null = null
      let newOutCursor: string | null = null

      if (wraithUrl && (wraithInCursor || wraithOutCursor)) {
        try {
          const activeNetwork = getNetworkName()
          const netParam = `network=${encodeURIComponent(activeNetwork)}`
          const feePayerAddr = signerPublicKey || walletAddress
          const fetches: Promise<Response>[] = []
          if (wraithInCursor)  fetches.push(fetch(`${wraithUrl}/transfers/incoming/${walletAddress}?limit=20&cursor=${wraithInCursor}&${netParam}`))
          if (wraithOutCursor) fetches.push(fetch(`${wraithUrl}/transfers/outgoing/${feePayerAddr}?limit=20&cursor=${wraithOutCursor}&${netParam}`))
          const responses = await Promise.all(fetches)
          let idx = 0

          if (wraithInCursor) {
            const res = responses[idx++]
            const data = res.ok ? await res.json() as WraithPage : { transfers: [] as WraithTransfer[], next_cursor: null }
            newInCursor = data.next_cursor ?? null
            additionalRecords.push(...data.transfers.map(t => ({
              id: `w-${t.id}`, type: 'received' as const,
              amount: formatStroops(t.amount),
              asset: assetFromContractId(t.contractId, activeNetwork),
              counterparty: t.fromAddress ?? 'unknown',
              timestamp: Math.floor(new Date(t.ledgerClosedAt).getTime() / 1000),
              hash: t.txHash,
            })))
          }

          if (wraithOutCursor) {
            const res = responses[idx++]
            const data = res.ok ? await res.json() as WraithPage : { transfers: [] as WraithTransfer[], next_cursor: null }
            newOutCursor = data.next_cursor ?? null
            additionalRecords.push(...data.transfers.map(t => ({
              id: `w-${t.id}`, type: 'sent' as const,
              amount: formatStroops(t.amount),
              asset: assetFromContractId(t.contractId, activeNetwork),
              counterparty: t.toAddress ?? 'unknown',
              timestamp: Math.floor(new Date(t.ledgerClosedAt).getTime() / 1000),
              hash: t.txHash,
            })))
          }
        } catch { /* Wraith unavailable — hide button, keep existing list */ }
      }

      setWraithInCursor(newInCursor)
      setWraithOutCursor(newOutCursor)
      setHasMorePages(horizonNextRef.current !== null || newInCursor !== null || newOutCursor !== null)
      if (additionalRecords.length > 0) appendActivityFeed(additionalRecords)
    } finally {
      setIsLoadingMore(false)
    }
  }, [walletAddress, wraithInCursor, wraithOutCursor])

  // Fetch live USDC prices from Lens after balances and LP positions load.
  // Runs in the background — does not block balance rendering and does not
  // interact with the inactivity lock (no user-activity signals are emitted).
  // Keyed on a stable string so users with unchanged/empty LP targets never
  // re-trigger price fetches.
  const lpPriceTargetKey = useMemo(() => {
    const targets = collectLpPriceTargets(
      resolveLpPositions(lpBalances, lpPoolsById, {}, getNetworkName()),
    )
    return targets
      .map((t) => (t.issuer ? `${t.code}:${t.issuer}` : t.code))
      .sort()
      .join(',')
  }, [lpBalances, lpPoolsById])

  useEffect(() => {
    const lpTargets = lpPriceTargetKey
      ? lpPriceTargetKey.split(',').map((entry) => {
          const sep = entry.indexOf(':')
          return sep === -1
            ? { code: entry, issuer: null }
            : { code: entry.slice(0, sep), issuer: entry.slice(sep + 1) }
        })
      : []
    const targets = [
      ...assets.map(a => ({ code: a.code, issuer: a.issuer })),
      ...lpTargets,
    ]
    if (targets.length === 0) return
    let cancelled = false
    fetchPrices(targets).then(result => {
      if (!cancelled) {
        // The timestamp travels with the price map into the module cache, so a
        // remount shows the moment these quotes were collected, not "now".
        const collectedAt = Date.now()
        cachedPrices = result
        cachedPricesTimestamp = collectedAt
        setPrices(result)
        setPricesTimestamp(collectedAt)
      }
    })
    return () => { cancelled = true }
  }, [assets, lpPriceTargetKey])

  // Load Blend lending positions whenever the wallet address is known.
  // Best-effort: an empty array is a valid portfolio state (no positions).
  useEffect(() => {
    if (!walletAddress) return
    let cancelled = false
    loadBlendPositions(walletAddress).then(positions => {
      if (!cancelled) setBlendPositions(positions)
    }).catch(() => { /* Blend offline — positions stay empty */ })
    return () => { cancelled = true }
  }, [walletAddress])

  // ── Service worker registration + background polling ─────────────────────
  useEffect(() => {
    if (!walletAddress || typeof window === 'undefined' || !('serviceWorker' in navigator)) return
    navigator.serviceWorker.register('/sw.js').then(reg => {
      const sw = reg.active ?? reg.installing ?? reg.waiting
      sw?.postMessage({ type: 'VEIL_REGISTER_ACCOUNT', account: walletAddress, cursor: 'now' })
    }).catch(() => { /* SW registration failed — non-fatal */ })
  }, [walletAddress])

  // ── Notification permission — ask once after first successful data load ───
  useEffect(() => {
    if (loading || transactions.length === 0) return
    if (typeof Notification === 'undefined') return
    if (Notification.permission !== 'default') return
    if (localStorage.getItem('veil_notif_asked')) return
    localStorage.setItem('veil_notif_asked', '1')
    Notification.requestPermission().catch(() => { /* denied — graceful degradation */ })
  }, [loading, transactions])

  // ── Deep-link: ?tx=<hash> from notification tap ───────────────────────────
  useEffect(() => {
    const hash = searchParams?.get('tx')
    if (!hash || transactions.length === 0) return
    const tx = transactions.find(t => t.hash === hash)
    if (tx) setSelectedTx(tx)
  }, [searchParams, transactions])

  const xlmBalance = assets.find(a => a.code === 'XLM')?.balance ?? null

  const handleFund = async () => {
    setIsFunding(true)
    setFundingError(null)
    try {
      // Friendbot only funds classic G... accounts, not C... contract addresses.
      // ensureFeePayer re-establishes the fee-payer (PRF-derived when supported,
      // legacy fallback otherwise) without persisting the seed to localStorage.
      const feePayer = await ensureFeePayer()
      if (!feePayer) throw new Error('No passkey found. Please register again.')
      const signerPublicKey = feePayer.publicKey()

      if (getNetwork().name !== 'testnet') {
        await fetchData()
        setFundingError(
          `Fee-payer restored. Fund ${signerPublicKey} with XLM from an external wallet to send or swap on mainnet.`
        )
        return
      }

      const friendbotUrl = buildFriendbotUrl(signerPublicKey)
      if (!friendbotUrl) {
        await fetchData()
        setFundingError('Friendbot is unavailable.')
        return
      }

      const res = await fetch(friendbotUrl)
      if (!res.ok) {
        // 400 means the account is already funded — just refresh balances
        if (res.status === 400) {
          await fetchData()
          return
        }
        throw new Error('Friendbot failed')
      }
      await new Promise(r => setTimeout(r, 2000))
      await fetchData()
    } catch (err: unknown) {
      setFundingError(err instanceof Error ? err.message : 'Funding failed. Please try again.')
    } finally {
      setIsFunding(false)
    }
  }

  // ── Sweep C... SAC balance to fee-payer ─────────────────────────────────────
  // Mirrors the signAuthEntry logic from useInvisibleWallet but without React
  // state management so it can be used in a plain async handler.
  const handleSweep = async () => {
    setIsSweeping(true)
    setSweepError(null)
    try {
      const feePayerKp = getFeePayerKeypair()
      const localSignAuthEntry = buildSignAuthEntry()

      // Moving the contract's own balance is a call `__check_auth` answers, so
      // the contract must exist. Wallets are deployed on first use; funds can
      // sit at an undeployed address, and this is exactly that first use.
      await ensureWalletDeployed(wallet.deploy, walletAddress)

      await sweepContractBalance(
        walletAddress!,
        feePayerKp,
        localSignAuthEntry,
        network.rpcUrl,
        network.networkPassphrase,
      )
      setSweepDismissed(false)
      await fetchData()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setSweepError(
        msg.includes('NotAllowedError') || msg.includes('cancelled')
          ? 'Passkey verification was cancelled. Please try again.'
          : msg
      )
    } finally {
      setIsSweeping(false)
    }
  }

  // ── Move an issued asset (USDC…) from C... to the fee-payer ────────────────
  // Same passkey-authorised transfer as the XLM sweep, with one step XLM does
  // not need: a G account cannot receive an asset it has no trustline for.
  const handleMoveAsset = async (asset: IssuedWalletAsset) => {
    setMovingAsset(`${asset.code}:${asset.issuer}`)
    setMoveError(null)
    try {
      await moveAssetToSpending(asset, walletAddress!, wallet.deploy)
      setMoveDismissed(false)
      await fetchData()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setMoveError(
        msg.includes('NotAllowedError') || msg.includes('cancelled')
          ? 'Passkey verification was cancelled. Please try again.'
          : msg
      )
    } finally {
      setMovingAsset(null)
    }
  }

  return (
    <div className="wallet-shell">

      {/* Header */}
      <header className="wallet-nav">
        <span style={{
          fontFamily: 'Anton, Impact, sans-serif',
          fontSize: '1.25rem', letterSpacing: '0.08em',
          color: 'var(--gold)', userSelect: 'none',
        }}>
          VEIL
        </span>
        {walletAddress && (
          <button
            onClick={async () => {
              await navigator.clipboard.writeText(walletAddress)
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            }}
            className='settings-button'
            style={{ color: "var(--color-muted)"}}
            title="Copy wallet address"
          >
            <span className="address-chip">
              {walletAddress.slice(0, 6)}…{walletAddress.slice(-6)}
            </span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" style={{ color: copied ? 'var(--teal)' : 'rgba(246,247,248,0.35)', flexShrink: 0 }}>
              {copied
                ? <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                : <><rect x="9" y="9" width="13" height="13" rx="2" stroke="currentColor" strokeWidth="1.75"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" stroke="currentColor" strokeWidth="1.75"/></>
              }
            </svg>
          </button>
        )}
        <button
          aria-label='Settings'
          onClick={() => router.push('/settings')}
          className='settings-button'
          style={{ color: "var(--color-muted)"}}
          title="Settings"
        >
          
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.75"/>
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </button>
      </header>

      <main className="wallet-main wallet-main--wide" style={{ paddingTop: '3rem', paddingBottom: '3rem' }}>


        {/* ── Header row: greeting, hide-amounts, add money, send ── */}
        <div className="vw-head">
          <div>
            <div className="vw-eyebrow">{greeting}</div>
            <div className="vw-title">Your wallet</div>
          </div>
          <div className="vw-actions">
            <button className="vw-pill" onClick={() => setHideAmounts(v => !v)}>
              {hideAmounts ? 'Show balances' : 'Hide balances'}
            </button>
            <button className="vw-pill" onClick={() => setSep24Modal('deposit')}>Add money</button>
            <button className="vw-pill" onClick={() => router.push('/send')}>
              <span aria-hidden="true">↗</span> Send
            </button>
          </div>
        </div>

        {/* ── Fee-payer missing banner (after cache clear) ── */}
        {!loading && !hasFeePayerKey && (
          <div style={{
            marginBottom: '1.5rem',
            padding: '1rem 1.25rem',
            background: 'var(--surface-md)',
            border: '1px solid var(--border-dim)',
            borderRadius: '12px',
          }}>
            <p style={{ fontSize: '0.875rem', color: 'var(--off-white)', marginBottom: '0.5rem', fontWeight: 500 }}>
              Signing key not found
            </p>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.55)', marginBottom: '0.875rem', lineHeight: 1.5 }}>
              Your browser storage was cleared. Tap below to set up a new fee-payer account so you can send, swap, and use the agent.
            </p>
            <button
              className="btn-secondary"
              onClick={handleFund}
              disabled={isFunding}
              style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', width: 'auto' }}
            >
              {isFunding
                ? <div className="spinner" style={{ width: '14px', height: '14px' }} />
                : 'Set up fee-payer'}
            </button>
            {fundingError && (
              <p style={{ color: 'var(--teal)', fontSize: '0.75rem', marginTop: '0.625rem' }}>{fundingError}</p>
            )}
          </div>
        )}

        {/* ── PRF downgrade warning banner (issue #629) ── */}
        {!loading && showPrfDowngrade && !prfDowngradeDismissed && (
          <div style={{
            marginBottom: '1.5rem',
            padding: '1rem 1.25rem',
            background: 'rgba(220,38,38,0.06)',
            border: '1px solid rgba(220,38,38,0.3)',
            borderRadius: '12px',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--off-white)', fontWeight: 500, marginBottom: '0.375rem' }}>
                Gas account: this browser can&apos;t derive the preferred one
              </p>
              <button
                id="dashboard-prf-downgrade-dismiss"
                onClick={() => setPrfDowngradeDismissed(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', fontSize: '1rem', lineHeight: 1, padding: '0 0 0 0.5rem' }}
                title="Dismiss"
              >
                ×
              </button>
            </div>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.55)', marginBottom: '0.875rem', lineHeight: 1.5 }}>
              Your wallet address is unaffected — it comes from the passkey itself, not from this. What changed is the account that pays network fees: this browser gave no WebAuthn PRF result, so an older derivation was used. Every device still derives that one too and prefers whichever account actually holds a balance, so once this one is funded it stays yours.{suggestSafari ? ' On iPhone and iPad only Safari offers PRF — open this page in Safari before funding anything if you would rather have the preferred derivation.' : ' Safari on iOS 18.4 or later supports PRF, if you would rather have the preferred derivation.'}
            </p>
            <button
              id="dashboard-prf-downgrade-details"
              className="btn-gold"
              onClick={() => router.push('/settings/fee-payer')}
              style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', color: 'var(--color-muted)' }}
            >
              View diagnostics
            </button>
          </div>
        )}

        {/* ── Sweep prompt: contract SAC balance detected ── */}
        {!loading && contractXlm > 0 && !sweepDismissed && (
          <div style={{
            marginBottom: '1.5rem',
            padding: '1rem 1.25rem',
            background: 'var(--surface-md)',
            border: '1px solid var(--border-dim)',
            borderRadius: '12px',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--off-white)', fontWeight: 500, marginBottom: '0.375rem' }}>
                Funds in contract wallet
              </p>
              <button
                onClick={() => setSweepDismissed(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', fontSize: '1rem', lineHeight: 1, padding: '0 0 0 0.5rem' }}
                title="Dismiss"
              >
                ×
              </button>
            </div>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.55)', marginBottom: '0.875rem', lineHeight: 1.5 }}>
              {contractXlm.toFixed(7)} XLM arrived at your contract address (C…) and can&apos;t be spent directly. Move it to your spending wallet to use it.
            </p>
            {sweepError && (
              <p style={{ color: 'var(--teal)', fontSize: '0.75rem', marginBottom: '0.625rem' }}>{sweepError}</p>
            )}
            <button
              className="btn-secondary"
              onClick={handleSweep}
              disabled={isSweeping}
              style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', width: 'auto' }}
            >
              {isSweeping
                ? <div className="spinner" style={{ width: '14px', height: '14px' }} />
                : 'Move to spending wallet'}
            </button>
          </div>
        )}


        {/* ── Move prompt: USDC (or another issued asset) held by the contract ── */}
        {!loading && walletHeld.length > 0 && !moveDismissed && (
          <div style={{
            marginBottom: '1.5rem',
            padding: '1rem 1.25rem',
            background: 'var(--surface-md)',
            border: '1px solid var(--border-dim)',
            borderRadius: '12px',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <p style={{ fontSize: '0.875rem', color: 'var(--off-white)', fontWeight: 500, marginBottom: '0.375rem' }}>
                Money in your wallet address
              </p>
              <button
                onClick={() => setMoveDismissed(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', fontSize: '1rem', lineHeight: 1, padding: '0 0 0 0.5rem' }}
                title="Dismiss"
              >
                ×
              </button>
            </div>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.55)', marginBottom: '0.875rem', lineHeight: 1.5 }}>
              Send, Swap and Pay use your spending wallet. Move this there to use it. You will be asked for your passkey.
            </p>
            {moveError && (
              <p style={{ color: 'var(--teal)', fontSize: '0.75rem', marginBottom: '0.625rem' }}>{moveError}</p>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              {walletHeld.map((asset) => {
                const key = `${asset.code}:${asset.issuer}`
                return (
                  <button
                    key={key}
                    className="btn-secondary"
                    onClick={() => handleMoveAsset(asset)}
                    disabled={movingAsset !== null}
                    style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', width: 'auto' }}
                  >
                    {movingAsset === key
                      ? <div className="spinner" style={{ width: '14px', height: '14px' }} />
                      : `Move ${asset.balance} ${asset.code} to spending wallet`}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* ── Three-column layout: center + right rail ──
            The row container. `.vw-center-col` and `.vw-rail` were written as
            flex children and left as plain siblings, so they stacked and the
            rail rendered full width under the activity feed instead of beside
            it. The CSS for the layout was there the whole time; nothing put the
            two columns in a row. */}
        {/* ── Balance plate and earning: full width, above the columns ──
            One total, one source: the plate and the portfolio card both read
            the memoized buildPortfolio result (#740), so the headline number
            and the bucket split can never disagree with each other. */}
          <div className="vw-balance-row">
            <div className="vw-silver">
              <div className="vw-silver__sheen" />
              <div className="vw-silver__label">Total balance</div>
              <div className="vw-silver__amountrow">
                <div className="vw-silver__amount">
                  {hideAmounts ? '••••' : (portfolio.totalUsd !== null ? usd(portfolio.totalUsd) : '—')}
                </div>
                {!hideAmounts && dayChange !== null && (
                  <span className={'vw-silver__delta ' + (dayChange >= 0 ? 'vw-silver__delta--up' : 'vw-silver__delta--down')}>
                    {dayChange >= 0 ? '▲' : '▼'} {Math.abs(dayChange).toFixed(2)}% · 24h
                  </span>
                )}
              </div>
              <div style={{ position: 'relative', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '24px', gap: '12px', flexWrap: 'wrap' }}>
                {([['Cash', portfolio.cashUsd], ['Lending', portfolio.lendingUsd], ['Invest', portfolio.investUsd]] as const).map(([label, bucketUsd]) => (
                  <div key={label} style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '10px', letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(15,15,15,0.6)', fontWeight: 700 }}>{label}</div>
                    <div style={{ fontSize: '15px', fontWeight: 700, color: '#0F0F0F', whiteSpace: 'nowrap' }}>
                      {hideAmounts ? '••••' : (bucketUsd !== null ? usd(bucketUsd) : '—')}
                    </div>
                  </div>
                ))}
              </div>
              {reserveInfo && !hideAmounts && (
                <div style={{ position: 'relative', marginTop: '10px', fontSize: '11px', color: '#0F0F0F', opacity: 0.8, lineHeight: 1.4 }}>
                  Reserved: <strong>{reserveInfo.totalReserve.toFixed(1)} XLM</strong> ({reserveInfo.reason})
                </div>
              )}
            </div>

            <div className="vw-panel" style={{ flex: 1, minWidth: 0, padding: '26px 28px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px' }}>
                <div className="vw-label">Earning</div>
                <div className="vw-meta">Blend USDC pool</div>
              </div>
              <p style={{ fontSize: '14px', color: 'rgba(246,247,248,0.6)', lineHeight: 1.7, marginTop: '16px' }}>
                Idle USDC can earn in the Blend pool. Nothing is deposited automatically —
                you approve every move with your passkey.
              </p>
              <div style={{ flex: 1 }} />
              <button className="vw-pill" style={{ alignSelf: 'flex-start', marginTop: '18px' }} onClick={() => router.push('/earn')}>
                Open earn
              </button>
            </div>
          </div>

        {/* ── Shielded pool balance. Flag-gated inside the card (V131); the
            scan stub below stands in for the V134 client until it lands. */}
        <PrivateBalanceCard
          balances={[]}
          syncState="syncing"
          hideAmounts={hideAmounts}
          recoveryWarning={privacyRecoveryUnsupported}
        />

        {/* ── Portfolio summary: total value split by cash, lending, invest, and LP positions ── */}
        {(assets.length > 0 || blendPositions.length > 0 || lpPositions.length > 0) && (
          <PortfolioSummary
            portfolio={portfolio}
            currencyCode={currencyCode}
            fxRate={fxRate}
            hideAmounts={hideAmounts}
            walletAddress={walletAddress}
          />
        )}

        {/* ── Two columns below the balance: assets wide on the left,
            activity and the agent narrow on the right, as the design has it.
            `.vw-center-col` and `.vw-rail` were written as flex children and
            left as plain siblings, so they stacked and the rail rendered full
            width under the feed. The layout CSS was there the whole time;
            nothing put the two columns in a row. */}
        <div className="vw-dash-row">
        <div className="vw-center-col">
          {/* ── Activity feed ── */}
          <div className="vw-panel" style={{ padding: '8px 26px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', padding: '20px 0 4px' }}>
              <div className="vw-label">Activity</div>
              <button className="vw-meta" style={{ background: 'none', border: 0, cursor: 'pointer' }} onClick={() => router.push('/activity')}>See all</button>
            </div>
            {recent.length === 0 ? (
              <p style={{ fontSize: '13px', color: 'rgba(246,247,248,0.4)', padding: '14px 0' }}>
                {loading ? 'Loading…' : activityLoadError ? 'Could not load recent activity.' : 'Nothing yet.'}
              </p>
            ) : (
              <>
                {activityLoadError && (
                  <p style={{ fontSize: '12px', color: 'rgba(246,247,248,0.45)', padding: '6px 0 4px' }}>
                    Could not load recent activity.
                  </p>
                )}
                {recent.map((tx) => (
                  <Row key={tx.id} className="vw-listrow" onClick={() => setSelectedTx(tx)}>
                    <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                      <span style={{ fontSize: '14px', fontWeight: 500 }}>
                        {tx.type === 'sent' ? 'Sent' : tx.type === 'swapped' ? 'Swapped' : 'Received'}
                      </span>
                      <span className="vw-meta">
                        {tx.counterparty.length > 12
                          ? tx.counterparty.slice(0, 6) + '…' + tx.counterparty.slice(-6)
                          : tx.counterparty}
                      </span>
                    </span>
                    <Amount className={`text-sm font-semibold shrink-0 ${tx.type === 'received' ? 'text-teal' : 'text-off-white'}`}>
                      {hideAmounts
                        ? '••••'
                        : (tx.type === 'sent' ? '-' : tx.type === 'received' ? '+' : '') + tx.amount + ' ' + tx.asset}
                    </Amount>
                  </Row>
                ))}
              </>
            )}
          </div>

          {/* ── Agent card (center bottom) ── */}
          <div className="vw-agent">
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div style={{ width: '28px', height: '28px', borderRadius: '50%', background: 'rgba(183,172,232,0.16)', border: '1px solid rgba(183,172,232,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '13px', color: '#B7ACE8', flexShrink: 0 }}>✦</div>
              <div className="vw-label vw-label--lilac">Agent</div>
            </div>
            <div style={{ fontFamily: 'Lora, Georgia, serif', fontStyle: 'italic', fontWeight: 600, fontSize: '19px', lineHeight: 1.4 }}>
              &ldquo;Swap 10 XLM to USDC and send it to Ada.&rdquo;
            </div>
            <p style={{ fontSize: '13px', color: 'rgba(246,247,248,0.55)', lineHeight: 1.6 }}>
              It builds the transactions. You sign each one with your passkey.
            </p>
            <button
              onClick={() => router.push('/agent')}
              style={{ border: '1px solid rgba(183,172,232,0.35)', color: '#B7ACE8', background: 'none', borderRadius: '100px', padding: '10px 20px', fontSize: '13px', fontWeight: 600, cursor: 'pointer', marginTop: '4px' }}
            >
              Open agent
            </button>
          </div>
        </div>

        {/* ── Right rail: the single asset list. Fed by the same portfolio
            lines the buckets above use — one implementation, one source of
            truth (#740). */}
        <div className="vw-rail">
          <div className="vw-panel" style={{ padding: '8px 28px 18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', padding: '20px 0 6px' }}>
              <div className="vw-label">Assets</div>
              <button className="vw-meta" style={{ background: 'none', border: 0, cursor: 'pointer' }} onClick={() => router.push('/assets')}>Manage</button>
            </div>
            {loading && portfolio.lines.length === 0 ? (
              <p style={{ fontSize: '13px', color: 'rgba(246,247,248,0.4)', padding: '16px 0' }}>Loading…</p>
            ) : portfolio.lines.length === 0 ? (
              <p style={{ fontSize: '13px', color: 'rgba(246,247,248,0.4)', padding: '16px 0' }}>
                No assets yet. Fund this address to get started.
              </p>
            ) : portfolio.lines.map((line) => (
              <Row
                key={line.code + '-' + (line.issuer ?? 'native')}
                className="vw-listrow"
                onClick={() => router.push(
                  line.issuer && line.status !== 'unresolved'
                    ? '/token/' + line.code + '?issuer=' + line.issuer
                    : '/token/' + line.code,
                )}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
                  <TokenIcon code={line.code} size={38} />
                  <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                    <span style={{ fontSize: '15px', fontWeight: 600 }}>{line.code}</span>
                    <span className="vw-meta">
                      {hideAmounts
                        ? '••••'
                        : line.status === 'unresolved'
                          ? 'Unknown contract'
                          : parseFloat(line.amount).toFixed(4) + ' ' + line.code}
                    </span>
                  </span>
                </span>
                <Amount className="text-[15px] font-semibold shrink-0">
                  {hideAmounts ? '••••' : (line.valueUsd !== null ? usd(line.valueUsd) : '—')}
                </Amount>
              </Row>
            ))}
          </div>
        </div>
        </div>

        {/* ── The routes the sidebar does not carry ───────────────────────
            Below the balance, not above it. The design opens on the money;
            these are somewhere to go afterwards, and they are the only way to
            reach Assets, Vault, Pools, NFTs and dApp connections at all. */}
        <div className="vw-more vw-more--scroll">
          <button className="vw-chip" onClick={() => router.push('/assets')}>Assets</button>
          <button className="vw-chip" onClick={() => setSep24Modal('withdraw')}>Withdraw</button>
          <button className="vw-chip" onClick={() => router.push('/vault')}>Vault</button>
          <button className="vw-chip" onClick={() => router.push('/pools')}>Pools</button>
          <button className="vw-chip" onClick={() => router.push('/nfts')}>NFTs</button>
          {multisigAvailable ? (
            <button className="vw-chip" onClick={() => router.push('/multisig')}>Multisig</button>
          ) : null}
          <button className="vw-chip" onClick={() => setShowConnectDapp(true)}>Connect dApp</button>
        </div>

      </main>

      {selectedTx && (
        <TxDetailSheet tx={selectedTx} onClose={() => setSelectedTx(null)} />
      )}

      <ConnectDAppModal
        isOpen={showConnectDapp}
        onClose={() => setShowConnectDapp(false)}
        onConnected={(name) => {
          setShowConnectDapp(false)
          setConnectToast(`Connected to ${name}`)
        }}
      />

      {connectToast && (
        <div
          style={{
            position: 'fixed',
            left: '50%',
            bottom: '1.25rem',
            transform: 'translateX(-50%)',
            zIndex: 70,
            background: 'rgba(32, 34, 38, 0.95)',
            border: '1px solid var(--border-dim)',
            borderRadius: '999px',
            padding: '0.625rem 0.95rem',
            color: 'var(--off-white)',
            fontSize: '0.8125rem',
          }}
        >
          {connectToast}
        </div>
      )}

      <WalletConnectApprovalModal />

      {sep24Modal && walletAddress && (
        <DepositModal
          mode={sep24Modal}
          walletAddress={walletAddress}
          onClose={() => setSep24Modal(null)}
        />
      )}
    </div>
  )
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<div className="wallet-shell"><main className="wallet-main" /></div>}>
      <DashboardPageContent />
    </Suspense>
  )
}

function ActionButton({ label, onClick, icon, badge }: { label: string; onClick: () => void; icon: React.ReactNode; badge?: boolean }) {
  return (
    <button
      onClick={onClick}
      className="card action-btn"
    >
      {badge && (
        <span style={{
          position: 'absolute', top: '8px', right: '8px',
          width: '10px', height: '10px', borderRadius: '50%',
          background: 'var(--gold)',
          border: '2px solid var(--near-black)',
          animation: 'badgePulse 2s ease-in-out infinite',
        }} />
      )}
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" style={{ color: 'var(--gold)' }}>
        {icon}
      </svg>
      <span>{label}</span>
    </button>
  )
}
