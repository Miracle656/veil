'use client'

import { filterPlainAssetBalances, type HorizonBalanceEntry } from '@/lib/lpPositions'
import { spendableNativeXlm } from '@/lib/reserves'
import { getUsdcIssuer } from '@/lib/network'
import { inclusionFee } from '@/lib/fees'
import { fetchPlatformFee, type PlatformFee } from '@/lib/platformFee'
import { canAffordSdexSwapFee } from '@/lib/sdexSwapFeeAttach'
import { horizonErrorMessage, loadPayingAccount } from '@/lib/horizonError'
import { PageHeader, Card, SectionLabel, Pill, TokenIcon } from '@/components/ui/primitives'
import { AssetMenu } from '@/components/AssetMenu'
import { formatTokenAmount } from '@/lib/formatTxAmount'
import { ArrowDownUp, ChevronDown } from 'lucide-react'
import {
  assetKey,
  parseSwapPrefill,
  resolveFlip,
  toDestAsset,
  type StellarAsset,
  type SwapPrefill,
} from './direction'
import {
  checkSwapAsset,
  classicAsset,
  noRouteMessage,
  pathPaysOut,
  swapAssetLabel,
  swapDestinations,
  swapRouteInput,
  type SwapAsset,
} from '@/lib/swapAssets'
import { getAssetIssuer } from '@/lib/assets'
import { checkSwap, leastOf } from '@/lib/swapCheck'
import { forgetTrade, keepTrade, sentTrade, settleSwapBefore, tradeOutcome } from '@/lib/unconfirmed'
import { formatUnits, parseUnits } from '@/lib/yield/units'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import {
  Keypair,
  TransactionBuilder,
  BASE_FEE,
  Operation,
  Asset,
  Horizon,
  Networks,
  Transaction,
} from '@stellar/stellar-sdk'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { walletLocal, walletSession } from '@/lib/walletStorage'
const Server = Horizon.Server
import { VeilMark } from '@/components/ui/VeilMark'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { getNetwork } from '@/lib/network'
import { beginTx, endTx } from '@/lib/txState'
import { takeLinkOut } from '@/lib/linkInAddress'
import { applyTxDeadline } from '@/lib/txValidity'
import { requirePasskey } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import { submitClassic } from '@/lib/submitClassic'
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { TxLink } from '@/components/ui/Job'
import {
  getSoroswapQuote,
  buildSoroswapSwapXdr,
  type SwapQuote,
} from '@/lib/soroswap'

const network = getNetwork()

// ── Constants ──────────────────────────────────────────────────────────────────
const DEBOUNCE_MS = 600
// Resolved per network — see getUsdcIssuer(). Previously pinned to the
// testnet issuer, which made mainnet swaps default to the wrong asset.
const DEFAULT_USDC = { code: 'USDC', issuer: getUsdcIssuer() }
/** What the receive side offers: XLM and each registered asset on this network, issuer included. */
const DESTINATIONS = swapDestinations(network.name)

function toSwapAsset(a: StellarAsset): SwapAsset {
  return { code: a.code, issuer: a.issuer ?? null }
}

const SLIPPAGE_OPTIONS = [
  { label: '0.1%', bps: 10 },
  { label: '0.5%', bps: 50 },
  { label: '1.0%', bps: 100 },
]

type Step = 'form' | 'confirm' | 'swapping' | 'done' | 'unconfirmed' | 'error'

/** The swap as the check shows it. This is what is signed, and nothing else. */
interface Reviewed {
  from: StellarAsset
  to: StellarAsset
  /** In smallest units, like the two after it. */
  pays: bigint
  gets: bigint
  /** The least that is accepted. */
  least: bigint
  /** The router's quote, or null on Stellar's own exchange. */
  quote: SwapQuote | null
  /** The way through Stellar's own exchange. */
  path: Asset[]
  /** Another coin is held for the first time, which is one step more. */
  first: boolean
  /** Veil's own fee; undefined while it is asked for. */
  veilFee: PlatformFee | null | undefined
}

const MOVED = 'The price has moved since this was shown, so nothing was sent. Look at the new price, then try again.'

/** The account that swaps, when its key is open here. */
function spendingAddress(): string | null {
  const secret = walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
  return secret ? Keypair.fromSecret(secret).publicKey() : null
}

/** A bid in XLM for each of `steps`, as the network may take it. */
const bidFor = (steps: number) => formatUnits(BigInt(inclusionFee()) * BigInt(steps))

// ── Swap Page ─────────────────────────────────────────────────────────────────
/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(SwapPage, <PageHeader title="Swap" />)

function SwapPage() {
  const router = useRouter()
  useInactivityLock()
  const [step, setStep] = useState<Step>('form')
  const [walletAddress, setWalletAddress] = useState<string | null>(null)

  // Assets & Amounts
  const [sourceBalances, setSourceBalances] = useState<StellarAsset[]>([])
  // Native XLM that can actually leave the account once the base reserve and
  // any selling liabilities are held back. Null until the account is loaded.
  const [spendableXlm, setSpendableXlm] = useState<string | null>(null)
  const [sourceAsset, setSourceAsset] = useState<StellarAsset | null>(null)
  const [destAsset, setDestAsset] = useState<StellarAsset>({
    code: 'USDC',
    issuer: DEFAULT_USDC.issuer,
    balance: '0',
  })
  const [sourceAmount, setSourceAmount] = useState('')
  const [destAmount, setDestAmount] = useState('')
  // Which token list is open: the pay side's, the receive side's, or neither.
  const [picker, setPicker] = useState<'in' | 'out' | null>(null)
  const closePicker = useCallback(() => setPicker(null), [])
  const payChipRef = useRef<HTMLButtonElement>(null)
  const receiveChipRef = useRef<HTMLButtonElement>(null)

  // Soroswap
  const [quote, setQuote] = useState<SwapQuote | null>(null)
  /** Raised to ask for a new quote of the same pair and amount. */
  const [quoteNonce, setQuoteNonce] = useState(0)
  const [usingSoroswap, setUsingSoroswap] = useState(false)
  const [isFetchingQuote, setIsFetchingQuote] = useState(false)

  // Classic SDEX fallback
  const [path, setPath] = useState<Asset[]>([])
  /** Why the quote came from the classic DEX rather than Soroswap, when it did. */
  const [venueNote, setVenueNote] = useState<string | null>(null)
  /** Guards against a slow quote for an earlier pair landing after the pair changed. */
  const quoteSeq = useRef(0)

  // Slippage
  const [slippageBps, setSlippageBps] = useState(50)
  const [showSlippage, setShowSlippage] = useState(false)

  /** What is on the check, from the moment it opens. */
  const [reviewed, setReviewed] = useState<Reviewed | null>(null)
  /** Two presses can come before the first is drawn. */
  const swappingNow = useRef(false)

  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [txHash, setTxHash] = useState<string | null>(null)

  const server = new Server(network.horizonUrl)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // A swap handed over by the agent (/swap?from=XLM&to=USDC&amount=10). Read on
  // mount, before balances load, so the pay side can pick the named asset.
  const prefillRef = useRef<SwapPrefill | null>(null)
  useEffect(() => {
    const prefill = parseSwapPrefill(window.location.search)
    prefillRef.current = prefill
    // A code from the agent is resolved to the one registered asset with that
    // code on this network — never matched against whatever else shares it.
    const wantedDest = prefill.to && prefill.to !== prefill.from
      ? DESTINATIONS.find((d) => d.code === prefill.to)
      : undefined
    if (wantedDest) setDestAsset(toDestAsset(wantedDest))
    if (prefill.amount) setSourceAmount(prefill.amount)
  }, [])

  // ── Load session ──
  useEffect(() => {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) { router.replace('/lock'); return }
    setWalletAddress(addr)
    fetchBalances(addr)
  }, [router])

  const fetchBalances = async (_addr: string) => {
    try {
      const signerSecret = walletSession.getItem('veil_signer_secret')
      const accountAddr = signerSecret
        ? Keypair.fromSecret(signerSecret).publicKey()
        : (walletLocal.getItem('veil_signer_public_key') || null)
      if (!accountAddr || accountAddr.startsWith('C')) {
        setErrorMsg('Signing key not found. Go to Dashboard and tap "Set up fee-payer" first.')
        return
      }
      const res = await fetch(`${network.horizonUrl}/accounts/${accountAddr}`)
      if (res.ok) {
        const data = await res.json()
        const assets: StellarAsset[] = filterPlainAssetBalances(
          (data.balances ?? []) as HorizonBalanceEntry[],
        ).map((b) => ({
          code: b.asset_type === 'native' ? 'XLM' : (b.asset_code as string),
          issuer: b.asset_issuer,
          balance: b.balance,
        }))
        setSpendableXlm(spendableNativeXlm(data))
        setSourceBalances(assets)
        // The asset the agent named, if the account holds the REGISTERED one;
        // otherwise XLM. A held impostor sharing the code is never picked.
        const wanted = prefillRef.current?.from
        const wantedIssuer = wanted && wanted !== 'XLM' ? getAssetIssuer(wanted, network.name) : null
        const wantedKey = wanted === 'XLM' ? 'native' : wantedIssuer ? `${wanted}:${wantedIssuer}` : null
        setSourceAsset(
          (wantedKey && assets.find((a) => assetKey(a) === wantedKey)) ||
            assets.find((a) => assetKey(a) === 'native') ||
            assets.find((a) => checkSwapAsset(toSwapAsset(a), network.name).ok) ||
            null,
        )
      }
    } catch (err) {
      console.error('Failed to fetch balances', err)
    }
  }

  // ── Quote fetching (Soroswap first, SDEX fallback) ──
  //
  // Both venues are asked about exactly one pair: the SAC derived from each
  // asset's code:issuer for Soroswap, `new Asset(code, issuer)` for the classic
  // DEX (#793). The DEX is tried only when Soroswap is unavailable or has no
  // route — never after Soroswap answered about a different asset — and a pair
  // neither venue can route is reported as such, not quoted as something else.
  useEffect(() => {
    // A new pair or amount invalidates whatever was quoted before it.
    const seq = ++quoteSeq.current
    setQuote(null)
    setPath([])
    setUsingSoroswap(false)
    setVenueNote(null)
    // The check opens with these figures, so none stays of another amount or pair.
    setDestAmount('')
    setIsFetchingQuote(false)
    const pays = parseUnits(sourceAmount)
    if (!sourceAsset || !destAsset || pays === null) {
      if (Number(sourceAmount) > 0) setErrorMsg('Enter an amount with at most 7 decimals.')
      return
    }

    const route = swapRouteInput(
      toSwapAsset(sourceAsset),
      toSwapAsset(destAsset),
      network.name,
      network.networkPassphrase,
    )
    if (!route.ok) {
      setErrorMsg(route.reason)
      return
    }

    if (debounceRef.current) clearTimeout(debounceRef.current)
    setIsFetchingQuote(true)

    debounceRef.current = setTimeout(async () => {
      const stale = () => seq !== quoteSeq.current
      setErrorMsg(null)

      // --- Try Soroswap aggregator first ---
      const signerSecret =
        walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
      const soroswap = await getSoroswapQuote({
        tokenIn: route.tokenIn,
        tokenOut: route.tokenOut,
        amountIn: pays.toString(),
        slippageBps,
        feePayerAddress: signerSecret ? Keypair.fromSecret(signerSecret).publicKey() : '',
      })
      if (stale()) return

      if (soroswap.ok) {
        setQuote(soroswap.quote)
        setUsingSoroswap(true)
        // Convert stroops back to display units
        setDestAmount(formatUnits(BigInt(soroswap.quote.amountOut)))
        setIsFetchingQuote(false)
        return
      }
      if (soroswap.kind === 'mismatch') {
        setErrorMsg(soroswap.reason)
        setIsFetchingQuote(false)
        return
      }

      // --- SDEX Fallback, for the same pair ---
      try {
        const source = classicAsset(route.from)
        const dest = classicAsset(route.to)
        const pathsResult = await server.strictSendPaths(source, formatUnits(pays), [dest]).call()
        if (stale()) return
        // Only a path that pays out the asset asked for is a quote for it.
        const bestPath = pathsResult.records.find((r) => pathPaysOut(r, route.to))
        if (bestPath) {
          setDestAmount(bestPath.destination_amount)
          setPath(
            bestPath.path.map((p: any) =>
              p.asset_type === 'native' || !p.asset_code
                ? Asset.native()
                : new Asset(p.asset_code, p.asset_issuer)
            )
          )
          setVenueNote(soroswap.reason)
        } else {
          setErrorMsg(noRouteMessage(route.from, route.to, network.name))
        }
      } catch (err) {
        if (stale()) return
        console.error('SDEX pathfind error', err)
        setErrorMsg('Could not get a quote for this pair. Check your connection and try again.')
      } finally {
        if (!stale()) setIsFetchingQuote(false)
      }
    }, DEBOUNCE_MS)

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [sourceAmount, sourceAsset, destAsset, slippageBps, quoteNonce])

  /** Back to the form after a failed swap, with a price of now and not the old error. */
  function tryAgain() {
    setErrorMsg(null)
    setDestAmount('')
    setQuoteNonce((n) => n + 1)
    setStep('form')
  }

  // One that nobody confirmed is asked about until it is known what became of it.
  useEffect(() => {
    if (step !== 'unconfirmed' || !txHash) return
    const account = spendingAddress()
    const kept = account ? sentTrade(network.name, account, 'swap') : null
    if (!account || kept?.hash !== txHash) return
    let here = true
    let timer: ReturnType<typeof setTimeout>
    const ask = async () => {
      const became = await tradeOutcome(network.name, kept)
      if (!here) return
      if (!became) {
        timer = setTimeout(ask, 4_000)
        return
      }
      forgetTrade(network.name, account, txHash, 'swap')
      if (became === 'went-through') return setStep('done')
      setErrorMsg('It did not go through, and nothing was swapped. You can try again.')
      setStep('error')
    }
    timer = setTimeout(ask, 4_000)
    return () => {
      here = false
      clearTimeout(timer)
    }
  }, [step, txHash])

  /** What is quoted now, or null when there is no quote. */
  const pays = parseUnits(sourceAmount)
  const gets = parseUnits(destAmount)
  const least = gets === null ? null : leastOf(gets, slippageBps, usingSoroswap ? quote?.rawQuote?.otherAmountThreshold : undefined)

  // ── The check ──
  // Veil's fee is asked for as it opens, so that it is on the screen before
  // anybody confirms, and the one that is taken is the one that was shown.
  // It rides on this transaction as one more payment, on Stellar's own exchange
  // only and only when the swap pays in XLM: then no second balance is ever
  // needed to carry it. The router's swap is a single Soroban invocation, which
  // has no room for a second operation.
  function openCheck() {
    if (!sourceAsset || pays === null || gets === null || !least) return
    const native = assetKey(sourceAsset) === 'native'
    const router = usingSoroswap && quote ? quote : null
    const carriesFee = !router && native && network.name === 'mainnet'
    const next: Reviewed = {
      from: sourceAsset,
      to: destAsset,
      pays,
      gets,
      least,
      quote: router,
      path,
      first: assetKey(destAsset) !== 'native' && !sourceBalances.some((b) => assetKey(b) === assetKey(destAsset)),
      veilFee: carriesFee ? undefined : null,
    }
    setReviewed(next)
    setStep('confirm')
    if (!carriesFee) return
    void fetchPlatformFee('XLM', Number(sourceAmount)).then((asked) => {
      const covered = asked && canAffordSdexSwapFee({
        spendableXlm: spendableXlm ?? '0',
        nativeAmountIn: formatUnits(pays),
        feeAmount: asked.amount,
        perOpBidStroops: Number(inclusionFee()),
        opsWithoutFee: next.first ? 2 : 1,
        addsTrustline: next.first,
      })
      // Only on the check it was asked for.
      setReviewed((now) => (now === next ? { ...next, veilFee: covered ? asked : null } : now))
    })
  }

  // ── Swap Execution ──
  async function handleSwap() {
    if (!reviewed || reviewed.veilFee === undefined || swappingNow.current) return
    swappingNow.current = true
    const { from, to, pays, least, veilFee } = reviewed
    beginTx()
    const link = takeLinkOut()
    /** Just before it is sent: from here on it may go through, and no other is made before it is known what became of it. */
    let sent: { account: string; hash: string } | null = null
    const sending = (account: string, hash: string, until: number | null) => {
      keepTrade(network.name, account, { hash, until, what: `${formatUnits(pays)} ${from.code} for ${to.code}` }, 'swap')
      sent = { account, hash }
      link.spent()
      setTxHash(hash)
    }
    const known = () => { if (sent) forgetTrade(network.name, sent.account, sent.hash, 'swap') }
    setTxHash(null)
    setStep('swapping')
    setErrorMsg(null)
    try {
      const signerSecret =
        walletSession.getItem('veil_signer_secret') ||
        walletLocal.getItem('veil_signer_secret')
      if (!signerSecret) {
        setErrorMsg('Signing key not found.')
        setStep('error')
        return
      }
      const signerKeypair = Keypair.fromSecret(signerSecret)
      const signerPubKey = signerKeypair.publicKey()

      await settleSwapBefore(network.name, signerPubKey)
      await requirePasskey()

      // The pair is re-checked at submit, not trusted from when it was quoted.
      const route = swapRouteInput(
        toSwapAsset(from),
        toSwapAsset(to),
        network.name,
        network.networkPassphrase,
      )
      if (!route.ok) {
        setErrorMsg(route.reason)
        setStep('error')
        return
      }
      const source = classicAsset(route.from)
      const dest = classicAsset(route.to)

      // ── Soroswap path ──
      if (reviewed.quote) {
        // Re-fetch an expired quote — for the same two contracts only, and for
        // no less than what was shown. If the router no longer gives that, say
        // so; do not switch venue, asset or price behind what was reviewed.
        let liveQuote: SwapQuote = reviewed.quote
        if (Date.now() > liveQuote.ttl) {
          const ask = async (slippage: number) => {
            const fresh = await getSoroswapQuote({
              tokenIn: route.tokenIn,
              tokenOut: route.tokenOut,
              amountIn: pays.toString(),
              slippageBps: slippage,
              feePayerAddress: signerPubKey,
            })
            if (!fresh.ok) throw new Error('There is no price to swap at just now. Nothing was sent. Try again in a moment.')
            return fresh.quote
          }
          // The tolerance below a new price can be less than what was shown. So it is given only the room that is left above that.
          liveQuote = await ask(slippageBps)
          const now = BigInt(liveQuote.amountOut)
          const room = now > least ? Number(((now - least) * 10_000n) / now) : 0
          if (room < 1) throw new Error(MOVED)
          if (room < slippageBps) liveQuote = await ask(room)
        }

        const xdr = await buildSoroswapSwapXdr(liveQuote, signerPubKey)

        if (!xdr) {
          throw new Error('Soroswap could not build this swap. Nothing was sent — please retry.')
        }

        const check = (tx: Transaction) => checkSwap(tx, { account: signerPubKey, paid: source, pays, got: dest, least, networkPassphrase: network.networkPassphrase })

        // Where Stellar's own exchange is the best way, the router gives a payment
        // and no call. That one goes through Horizon, with a sequence and a bid of our own.
        const routed = TransactionBuilder.fromXDR(xdr, network.networkPassphrase)
        if (!('innerTransaction' in routed) && routed.operations.every(({ type }) => type !== 'invokeHostFunction')) {
          const builder = new TransactionBuilder(await loadPayingAccount(() => server.loadAccount(signerPubKey)), {
            fee: inclusionFee(),
            networkPassphrase: network.networkPassphrase,
          }).addMemo(routed.memo)
          for (const operation of routed.toEnvelope().v1().tx().operations()) builder.addOperation(operation)
          await applyTxDeadline(builder, server)
          const tx = builder.build()
          check(tx)
          tx.sign(signerKeypair)
          const hash = await submitClassic(server, tx, (hash) => sending(signerPubKey, hash, Number(tx.timeBounds?.maxTime) || null))
          known()
          setTxHash(hash)
          setStep('done')
          return
        }

        const hash = await signAndSubmitSorobanXdr({
          xdr,
          signerSecret,
          rpcUrl: network.rpcUrl,
          networkPassphrase: network.networkPassphrase,
          check,
          onSending: ({ hash, validUntil }) => sending(signerPubKey, hash, validUntil),
        })
        known()
        setTxHash(hash)
        setStep('done')
        return
      }

      // ── Classic SDEX fallback ──
      const account = await loadPayingAccount(() => server.loadAccount(signerPubKey))

      const hasTrustline =
        dest.isNative() ||
        account.balances.some(
          (b: any) =>
            b.asset_code === dest.getCode() && b.asset_issuer === dest.getIssuer()
        )

      const txBuilder = new TransactionBuilder(account, {
        fee: inclusionFee(),
        networkPassphrase: network.networkPassphrase,
      })
      // No deadline here. It is set last, just before build(), so that nothing
      // before it can use up the time the transaction has to land.

      const accountLike = account as unknown as Parameters<typeof spendableNativeXlm>[0]
      const addsTrustline = !hasTrustline

      if (!hasTrustline) {
        txBuilder.addOperation(Operation.changeTrust({ asset: dest }))
      }

      txBuilder.addOperation(
        Operation.pathPaymentStrictSend({
          sendAsset: source,
          sendAmount: formatUnits(pays),
          destination: signerPubKey,
          destAsset: dest,
          destMin: formatUnits(least),
          path: reviewed.path,
        })
      )

      // The Veil fee that the check showed, and no other (see openCheck).
      // Appended after the user's own operations, and dropped whenever the
      // account cannot cover it at the transaction's REAL cost — including the
      // extra operation's share of the fee bid and the 0.5 XLM reserve a
      // changeTrust in this same transaction locks (#1201). A fee nobody asked
      // for must never turn a swappable balance into a failed swap. The rule
      // is the mobile app's, byte for byte — see lib/sdexSwapFeeAttach.ts.
      if (
        veilFee &&
        canAffordSdexSwapFee({
          spendableXlm: spendableNativeXlm(accountLike),
          nativeAmountIn: formatUnits(pays),
          feeAmount: veilFee.amount,
          perOpBidStroops: Number(inclusionFee()),
          // Counted, never built: build() moves the account's sequence number
          // on, so building here and again below sent a number the network
          // had not reached and every such swap came back tx_bad_seq.
          opsWithoutFee: addsTrustline ? 2 : 1,
          addsTrustline,
        })
      ) {
        txBuilder.addOperation(
          Operation.payment({
            destination: veilFee.destination,
            asset: Asset.native(),
            amount: veilFee.amount,
          })
        )
      }

      await applyTxDeadline(txBuilder, server)
      const tx = txBuilder.build()
      tx.sign(signerKeypair)
      const hash = await submitClassic(server, tx, (hash) => sending(signerPubKey, hash, Number(tx.timeBounds?.maxTime) || null))
      known()
      setTxHash(hash)
      setStep('done')
    } catch (err: unknown) {
      // It may have gone through, so it is not offered again.
      if (err instanceof UnconfirmedTransactionError) {
        setTxHash(err.hash)
        setStep('unconfirmed')
        return
      }
      // Everything else says that it did not go through.
      known()
      // A dismissed prompt is not a failed swap: go back to the confirmation
      // the user was reviewing, with no error banner and no transaction built.
      if (isPasskeyCancellation(err)) {
        setErrorMsg(null)
        setStep('confirm')
        return
      }
      setErrorMsg(horizonErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)))
      setStep('error')
    } finally {
      swappingNow.current = false
      endTx()
      link.release()
    }
  }

  const rate =
    sourceAmount && destAmount
      ? (parseFloat(destAmount) / parseFloat(sourceAmount)).toFixed(4)
      : null

  /** Each step has its own bid. What a call of the router takes is worked out as it is sent. */
  const steps = (first: boolean, veil: boolean) => 1 + (first ? 1 : 0) + (veil ? 1 : 0)
  const networkFee = (router: boolean, count: number) => (router ? 'Usually less than 0.02 XLM' : `${bidFor(count)} XLM`)
  const labelOf = (a: StellarAsset) => swapAssetLabel(toSwapAsset(a), network.name)

  const flip = resolveFlip(sourceAsset, destAsset, sourceBalances, DESTINATIONS)
  // What the pay side can actually spend: native XLM less what the reserve
  // holds back, any other asset its balance. This is also what Max fills in.
  const payableIn = sourceAsset
    ? sourceAsset.code === 'XLM' && !sourceAsset.issuer && spendableXlm !== null
      ? spendableXlm
      : sourceAsset.balance
    : ''
  const heldOut = sourceBalances.find((b) => assetKey(b) === assetKey(destAsset))?.balance ?? null
  const showHeldOut = heldOut !== null && parseFloat(heldOut) > 0
  // Every place the swap names an asset names its issuer too, so the user can
  // see which USDT0 (of eight) they are trading (#793).
  const payLabel = sourceAsset ? swapAssetLabel(toSwapAsset(sourceAsset), network.name) : '—'
  const receiveLabel = swapAssetLabel(toSwapAsset(destAsset), network.name)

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
            <path
              d="M10 3L5 8l5 5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Dashboard
        </button>
        <VeilMark size={22} />
      </nav>

      <main className="wallet-main wallet-main--wide">
        <div style={{ marginBottom: '1.75rem' }}>
          <PageHeader
            title="Swap"
            action={step === 'form' &&
              <Pill
                variant={showSlippage ? 'outline-gold' : 'ghost'}
                onClick={() => setShowSlippage((v) => !v)}
              >
                {slippageBps / 100}% slippage
              </Pill>
            }
          />
        </div>

        {/* Slippage selector */}
        {showSlippage && step === 'form' && (
          <Card className="mb-4">
            <div className="flex items-center gap-2">
              <SectionLabel tone="dim">Slippage</SectionLabel>
              <div className="flex gap-2 ml-auto">
                {SLIPPAGE_OPTIONS.map((opt) => (
                  <Pill
                    key={opt.bps}
                    variant={slippageBps === opt.bps ? 'outline-gold' : 'ghost'}
                    onClick={() => { setSlippageBps(opt.bps); setShowSlippage(false) }}
                  >
                    {opt.label}
                  </Pill>
                ))}
              </div>
            </div>
          </Card>
        )}

        {step === 'form' && (
          <div className="vw-row vw-row--first vw-row--top">
            <div className="vw-swapcol">
            {/* Pay over receive with the direction toggle on the seam between
                them, as the mobile app lays it out. Each side names its token
                with a logo chip that opens the token list; the venue the quote
                came from is in the Route card. */}
            <div className="vw-swappair">
              <div className="vw-swapleg vw-swapleg--top">
                <div className="vw-swapleg__head">
                  <span className="vw-swapleg__label">You pay</span>
                  {sourceAsset && (
                    <span className="vw-swapleg__bal">
                      {formatTokenAmount(payableIn || '0')} available
                      <button type="button" className="vw-swapleg__max" onClick={() => setSourceAmount(payableIn)}>
                        Max
                      </button>
                    </span>
                  )}
                </div>
                <div className="vw-swapleg__row">
                  <input
                    className="vw-swapleg__amount"
                    type="number"
                    inputMode="decimal"
                    placeholder="0"
                    aria-label="Amount to pay"
                    value={sourceAmount}
                    onChange={(e) => setSourceAmount(e.target.value)}
                  />
                  <div className="vw-tokenchip-wrap">
                    <button
                      ref={payChipRef}
                      type="button"
                      className="vw-tokenchip"
                      aria-haspopup="listbox"
                      aria-expanded={picker === 'in'}
                      aria-label={sourceAsset ? `Paying with ${sourceAsset.code}. Change token` : 'Choose a token to pay with'}
                      onClick={() => setPicker((open) => (open === 'in' ? null : 'in'))}
                    >
                      {sourceAsset && <TokenIcon code={sourceAsset.code} size={26} />}
                      <span>{sourceAsset?.code ?? 'Choose'}</span>
                      <ChevronDown size={16} strokeWidth={2} aria-hidden="true" />
                    </button>
                    {picker === 'in' && (
                      <AssetMenu
                        placement="popover"
                        label="Token to pay with"
                        anchorRef={payChipRef}
                        // Keyed by code:issuer, so two holdings that share a code
                        // stay two options. One that shares a REGISTERED code
                        // without its issuer is listed but cannot be picked.
                        options={sourceBalances.map((b) => ({
                          key: assetKey(b),
                          code: b.code,
                          issuer: b.issuer ?? null,
                          balance: b.balance,
                          disabledReason: checkSwapAsset(toSwapAsset(b), network.name).ok
                            ? undefined
                            : 'Unregistered issuer, can’t be swapped',
                        }))}
                        selectedKey={sourceAsset ? assetKey(sourceAsset) : null}
                        onSelect={(option) =>
                          setSourceAsset(sourceBalances.find((b) => assetKey(b) === option.key) || null)
                        }
                        onClose={closePicker}
                      />
                    )}
                  </div>
                </div>
              </div>

              <div className="vw-swapleg vw-swapleg--bottom">
                <div className="vw-swapleg__head">
                  <span className="vw-swapleg__label">You receive</span>
                  {showHeldOut && (
                    <span className="vw-swapleg__bal">{formatTokenAmount(heldOut!)} held</span>
                  )}
                </div>
                <div className="vw-swapleg__row">
                  <output
                    aria-label="Amount you receive"
                    aria-live="polite"
                    className={
                      'vw-swapleg__amount vw-swapleg__amount--out' +
                      (destAmount && !isFetchingQuote ? '' : ' vw-swapleg__amount--empty')
                    }
                  >
                    {isFetchingQuote ? '…' : destAmount ? formatTokenAmount(destAmount) : '0'}
                  </output>
                  <div className="vw-tokenchip-wrap">
                    <button
                      ref={receiveChipRef}
                      type="button"
                      className="vw-tokenchip"
                      aria-haspopup="listbox"
                      aria-expanded={picker === 'out'}
                      aria-label={`Receiving ${destAsset.code}. Change token`}
                      onClick={() => setPicker((open) => (open === 'out' ? null : 'out'))}
                    >
                      <TokenIcon code={destAsset.code} size={26} />
                      <span>{destAsset.code}</span>
                      <ChevronDown size={16} strokeWidth={2} aria-hidden="true" />
                    </button>
                    {picker === 'out' && (
                      <AssetMenu
                        placement="popover"
                        label="Token to receive"
                        anchorRef={receiveChipRef}
                        options={DESTINATIONS.map((d) => ({
                          key: assetKey(d),
                          code: d.code,
                          issuer: d.issuer ?? null,
                          balance: sourceBalances.find((b) => assetKey(b) === assetKey(d))?.balance ?? null,
                        }))}
                        selectedKey={assetKey(destAsset)}
                        onSelect={(option) => {
                          const next = DESTINATIONS.find((d) => assetKey(d) === option.key)
                          if (next) setDestAsset(toDestAsset(next))
                        }}
                        onClose={closePicker}
                      />
                    )}
                  </div>
                </div>
              </div>

              <button
                type="button"
                className="vw-swapflip"
                aria-label="Swap direction"
                disabled={!flip}
                title={flip ? 'Swap direction' : 'This pair cannot be flipped'}
                onClick={() => {
                  if (!flip) return
                  setDestAsset(flip.nextDest)
                  setSourceAsset(flip.nextSource)
                  // The receive amount becomes what we now pay; the quote effect
                  // refills the other side rather than showing a stale figure.
                  setSourceAmount(destAmount)
                  setDestAmount('')
                }}
              >
                <ArrowDownUp size={18} strokeWidth={2.25} aria-hidden="true" />
              </button>
            </div>

            {errorMsg && (
              <div
                className="card"
                style={{ background: 'rgba(255,0,0,0.05)', border: '1px solid rgba(255,0,0,0.1)' }}
              >
                <p className="text-[13px] text-up text-center">
                  {errorMsg}
                </p>
              </div>
            )}

            <div style={{ marginTop: '0.5rem' }}>
              <button
                className="btn-gold"
                onClick={openCheck}
                disabled={pays === null || !least || isFetchingQuote || !!errorMsg}
              >
                Review swap
              </button>
            </div>
            </div>

            <div className="vw-swapside">
            {/* Route panel.
                Always rendered, with a dash where a figure is not known yet.
                It was gated on having a quote, so the whole right-hand column
                was empty until an amount was typed and then appeared all at
                once. Showing the shape of the answer before there is one also
                tells the user what they will be told before they commit: which
                venue, how much impact, what the fee is. */}
              <Card>
                <SectionLabel tone="dim" className="mb-3">Route</SectionLabel>
                <div className="flex flex-col gap-2">
                  <Row label="Pay" value={payLabel} />
                  <Row label="Receive" value={receiveLabel} />
                  <Row
                    label="Rate"
                    value={rate ? `1 ${sourceAsset?.code} ≈ ${rate} ${destAsset.code}` : '—'}
                  />
                  <Row
                    label="Venue"
                    value={rate ? (usingSoroswap && quote ? quote.protocols.join(' · ') : 'SDEX') : '—'}
                  />
                  {rate && venueNote && <Row label="Why SDEX" value={venueNote} />}
                  <Row
                    label="Price impact"
                    value={
                      usingSoroswap && quote && rate
                        ? quote.priceImpact < 0.005
                          ? '< 0.01%'
                          : `${(quote.priceImpact * 100).toFixed(2)}%`
                        : '—'
                    }
                  />
                  <Row label="Slippage" value={`${slippageBps / 100}%`} />
                  {/* Just the figure. The longer "paid by fee-payer" broke
                      mid-word in this column, and the confirm step says who
                      pays it anyway. */}
                  <Row label="Network fee" value={networkFee(usingSoroswap, 1)} />
                  <Row
                    label="Min. received"
                    value={
                      rate && least
                        ? `${formatUnits(least)} ${receiveLabel}`
                        : '—'
                    }
                  />
                </div>
              </Card>
            </div>
          </div>
        )}

        {step === 'confirm' && reviewed && (
          <div className="flex flex-col gap-5">
            <Card>
              <SectionLabel tone="dim" className="mb-4">Confirm swap</SectionLabel>
              <div className="flex flex-col gap-3">
                <Row label="Pay" value={`${formatUnits(reviewed.pays)} ${labelOf(reviewed.from)}`} />
                <Row label="Receive (est.)" value={`${formatUnits(reviewed.gets)} ${labelOf(reviewed.to)}`} />
                <Row label="Min. received" value={`${formatUnits(reviewed.least)} ${labelOf(reviewed.to)}`} />
                <Row label="Slippage tolerance" value={`${slippageBps / 100}%`} />
                {reviewed.quote && (
                  <>
                    <Row
                      label="Price impact"
                      value={
                        reviewed.quote.priceImpact < 0.005
                          ? '< 0.01%'
                          : `${(reviewed.quote.priceImpact * 100).toFixed(2)}%`
                      }
                    />
                    <Row label="Route" value={reviewed.quote.protocols.join(' · ')} />
                  </>
                )}
                {!reviewed.quote && <Row label="Route" value={venueNote ? `SDEX — ${venueNote}` : 'SDEX'} />}
                <Row label="Network fee" value={networkFee(!!reviewed.quote, steps(reviewed.first, !!reviewed.veilFee))} />
                {reviewed.veilFee !== null && (
                  <Row label="Veil fee" value={reviewed.veilFee ? `${reviewed.veilFee.amount} ${reviewed.veilFee.assetCode}` : '…'} />
                )}
              </div>
            </Card>
            <div className="flex flex-col gap-3">
              <button className="btn-gold" onClick={handleSwap} disabled={reviewed.veilFee === undefined}>
                Confirm swap
              </button>
              <button className="btn-ghost" onClick={() => setStep('form')}>
                Edit
              </button>
            </div>
          </div>
        )}

        {step === 'swapping' && (
          <Card className="text-center">
            <div className="flex justify-center mb-4">
              <div className="spinner spinner-light" />
            </div>
            <p className="font-medium">{txHash ? 'Sending…' : 'Waiting for passkey…'}</p>
            <p className="text-[13px] text-muted mt-2">
              {txHash ? 'Waiting for Stellar to confirm it' : 'Approve with your passkey to continue'}
            </p>
            {txHash && <p className="mt-2"><TxLink hash={txHash} /></p>}
          </Card>
        )}

        {step === 'done' && (
          <Card className="flex flex-col gap-5 items-center text-center">
            <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
              <circle cx="20" cy="20" r="19" stroke="var(--up)" strokeWidth="1.5" />
              <path
                d="M13 20.5l5 5 9-9"
                stroke="var(--up)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <div>
              <p className="font-lora font-semibold text-[1.25rem]">
                Swap successful
              </p>
              {txHash && (
                <p className="font-mono text-[12px] text-faint mt-2 break-all">
                  {txHash.slice(0, 20)}...
                </p>
              )}
            </div>
            <button className="btn-gold" onClick={() => router.push('/dashboard')}>
              Done
            </button>
          </Card>
        )}

        {step === 'unconfirmed' && (
          <Card className="flex flex-col gap-5 items-center text-center">
            <div>
              <p className="font-lora font-semibold text-[1.25rem]">Sent, not confirmed yet</p>
              <p role="status" className="text-[13px] text-muted mt-2">{UNCONFIRMED_MESSAGE}</p>
            </div>
            {txHash && <TxLink hash={txHash} />}
            <button className="btn-gold" onClick={() => router.push('/dashboard')}>
              Done
            </button>
          </Card>
        )}

        {step === 'error' && (
          <Card className="flex flex-col gap-5 items-center text-center">
            <div className="text-up text-[2.5rem]">!</div>
            <div>
              <p className="font-medium">Swap failed</p>
              <p className="text-[13px] text-muted mt-2">
                {errorMsg}
              </p>
            </div>
            <button className="btn-ghost" onClick={tryAgain}>
              Try again
            </button>
          </Card>
        )}
      </main>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between items-start gap-4">
      <span className="text-[13px] text-muted shrink-0">
        {label}
      </span>
      <span className="text-[14px] text-right break-all">
        {value}
      </span>
    </div>
  )
}
