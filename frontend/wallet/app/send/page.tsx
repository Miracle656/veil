'use client'

import { useActivityFeed } from '@/lib/activityFeed'
import { inclusionFee } from '@/lib/fees'
import { maxSendable as libMaxSendable } from '@/lib/sendable'
import { formatLocalDateTime, projectedUnlockTimestamp, sendAmountLimitMessage } from '@/lib/savings'
import {
  fetchLatestLedgerTimestamp,
  fetchVaultDetails,
  VAULT_STORAGE_KEY,
  type VaultDetails,
} from '@/lib/vault'
import { Nav, PageHeader } from '@/components/ui/primitives'
import { Shield } from 'lucide-react'
import React, { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { resolveFederation } from '@/lib/federation'

import {
  Keypair, TransactionBuilder, BASE_FEE, Asset, Operation, Memo,
  Contract, rpc as SorobanRpc, nativeToScVal, Horizon,
} from '@stellar/stellar-sdk'
import { fetchPlatformFee } from '@/lib/platformFee'
import { walletLocal, walletSession } from '@/lib/walletStorage'
const Server = Horizon.Server
import { ContactPicker } from '@/components/ContactPicker'
import { QrScanner } from '@/components/QrScanner'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { readPaymentRequest, resolveRequestedAsset, type IssuedAsset } from '@/lib/requestedAsset'
// #704: SEP-7 URIs may declare the memo kind; it is parsed alongside the
// memo so the submit path builds the right Stellar Memo instead of assuming
// text.
import { buildStellarMemo, validateMemo } from '@/lib/sep7'
import { getRegisteredAsset } from '@/lib/assets'
import { buildSep7Memo, type Sep7MemoType } from '@/lib/sep7'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { horizonErrorMessage, loadPayingAccount } from '@/lib/horizonError'
import { filterPlainAssetBalances, type HorizonBalanceEntry } from '@/lib/lpPositions'
import { spendableNativeXlm } from '@/lib/reserves'
import { validateMemoText } from '@/lib/memo'

import { getNativeAssetContractId, getNetwork, getNetworkName } from '@/lib/network'
import { beginTx, endTx } from '@/lib/txState'
import { TX_VALID_SECONDS, applyTxDeadline } from '@/lib/txValidity'
import { fetchPrices } from '@/lib/fetchPrice'
import { formatFiat, hydrateCurrency, useCurrency } from '@/lib/currency'
import { isPrivacyEnabled } from '@/lib/privacy/config'
import { getConnectApp, referenceMemo, type PendingConnect } from '@/lib/connect'
import { ALLOW_DEMO_APP, answer, clearPending, readPending } from '@/lib/connectWindow'
import { readContractAssetBalances } from '@/lib/contractAssets'
import { movableWalletAssets, walletBalanceToOffer, type IssuedWalletAsset } from '@/lib/moveFromWallet'
import { moveAssetToSpending } from '@/lib/moveToSpending'
// TODO(#1003): remove platform limitation warning when multi-origin contract ships
import {
  FIRST_SPEND_LIMITATION_MESSAGE,
  isFirstSpend,
  markFirstSpendCompleted,
} from '@/lib/platformLimitation'

const network = getNetwork()

type Step = 'form' | 'confirm' | 'signing' | 'done' | 'error'

interface WalletAsset {
  code: string
  issuer: string | null
  contractId: string | null
  /** Decimal string from Horizon. '0' when the account could not be loaded. */
  balance: string
  /**
   * What the network will actually let go of: the balance less the reserve it
   * locks. Only XLM has one, so for issued assets this equals the balance. Held
   * separately from `balance` because both are true and the screen needs each —
   * the balance is what the account holds, this is what it can send.
   */
  spendable?: string
}

function assetKey(a: WalletAsset): string {
  return a.issuer ? `${a.code}:${a.issuer}` : a.code
}

/** The page's assets carry the reserve-adjusted figure; the arithmetic lives in lib. */
function maxSendable(asset: WalletAsset): number {
  return libMaxSendable(asset, inclusionFee())
}

/** An issuer as the review screen names it: who, when registered, then the full account. */
function issuerLabel(code: string, issuer: string): string {
  const registered = getRegisteredAsset(code)
  return registered && registered.issuer === issuer ? `${registered.issuerName} · ${issuer}` : issuer
}

function shortIssuer(issuer: string): string {
  return `${issuer.slice(0, 4)}…${issuer.slice(-4)}`
}

export default function SendPage() {
  const router = useRouter()
  useInactivityLock()
  const [step, setStep]               = useState<Step>('form')
  const [recipient, setRecipient]     = useState('')
  const [resolvedAddress, setResolvedAddress] = useState<string | null>(null)
  const [isResolvingName, setIsResolvingName] = useState(false)
  const [nameResolutionError, setNameResolutionError] = useState<string | null>(null)
  const [amount, setAmount]           = useState('')
  const [memo, setMemo]               = useState('')
  // TODO(#1003): remove platform limitation warning when multi-origin contract ships
  const [isFirstSpendNotice, setIsFirstSpendNotice] = useState(false)

  useEffect(() => {
    const trimmed = recipient.trim()
    if (!trimmed.includes('*')) {
      setResolvedAddress(null)
      setNameResolutionError(null)
      setIsResolvingName(false)
      return
    }

    let active = true
    setIsResolvingName(true)
    setNameResolutionError(null)

    resolveFederation(trimmed)
      .then((res) => {
        if (active) {
          setResolvedAddress(res.account_id)
          setIsResolvingName(false)
        }
      })
      .catch((err) => {
        if (active) {
          setResolvedAddress(null)
          setNameResolutionError(err instanceof Error ? err.message : 'Could not resolve federation name')
          setIsResolvingName(false)
        }
      })

    return () => {
      active = false
    }
  }, [recipient])
  /**
   * The exact asset a payment request asked for, held until the account's
   * balances load so it can be selected by `code:issuer` rather than lost when
   * the list arrives. `null` means the request named none (or native XLM).
   */
  const [requestedAsset, setRequestedAsset] = useState<IssuedAsset | null>(null)
  /**
   * True when the screen that handed off this payment can only be paid in the
   * asset it named. Cash out sets it: the order is priced in USDC, and the same
   * number sent in XLM is a different amount of money. On 2026-11-15 a user
   * without enough USDC switched the picker to XLM and paid a USDC order with
   * the same figure in XLM, twice.
   */
  const [assetLocked, setAssetLocked]       = useState(false)
  /** Why the last payment request was refused, in words (#791). */
  const [requestError, setRequestError]     = useState<string | null>(null)
  /**
   * SEP-7 `memo_type` for the memo above. A memo of the wrong type is credited
   * by nobody, so the type travels with the value rather than being assumed
   * to be text (#817).
   */
  const [memoType, setMemoType]       = useState<Sep7MemoType | string | undefined>()
  /**
   * Only MEMO_TEXT carries the 28-byte cap. A MEMO_ID is a uint64 and
   * MEMO_HASH / MEMO_RETURN are 32 raw bytes written as 64 hex (or base64)
   * characters, so applying the text cap to them would refuse valid links.
   */
  const memoIsText = !memoType || String(memoType).toUpperCase().replace(/^MEMO_/, '') === 'TEXT'
  const memoLengthError = memoIsText ? validateMemoText(memo) : null
  /** What the memo field shows: the first reason the memo cannot be sent, if any. */
  const memoFieldError = memo ? validateMemo(memo, memoType) : null

  /**
   * Prefill from the query string, so another screen can hand off a payment it
   * already knows the details of. Cash out uses this to send the deposit: the
   * address and amount come from the order, and retyping either is a way to
   * lose money to a typo.
   *
   * An asset is carried as `asset` plus `issuer`. A code without its issuer, or
   * with an issuer Veil does not recognise, refuses the whole handoff — a
   * half-applied request is how the wrong USDT0 gets paid.
   *
   * Read once on mount rather than watched. These are an opening position, not
   * a binding: whatever the user does to the fields afterwards stands.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return
    const q = new URLSearchParams(window.location.search)
    const code = q.get('asset') ?? undefined
    const issuer = q.get('issuer') ?? undefined
    if (code || issuer) {
      const resolved = resolveRequestedAsset(code, issuer, getNetworkName())
      if (!resolved.ok) { setRequestError(resolved.reason); return }
      setRequestedAsset(resolved.asset)
      if (q.get('lock') === 'asset') setAssetLocked(true)
    }
    const to = q.get('to')
    const amt = q.get('amount')
    const m = q.get('memo')
    const rawMt = (q.get('memo_type') ?? '').toLowerCase().trim()
    const normalizedMt = rawMt.startsWith('memo_') ? rawMt.slice(5) : rawMt
    const mt = ['text', 'id', 'hash', 'return'].includes(normalizedMt)
      ? normalizedMt
      : null
    if (to) setRecipient(to)
    if (amt) setAmount(amt)
    if (m) setMemo(m)
    if (m && mt) setMemoType(mt)
  }, [])
  // TODO(#1003): remove platform limitation check when multi-origin contract ships
  useEffect(() => {
    if (step === 'confirm') {
      const addr = walletSession.getItem('invisible_wallet_address') || walletLocal.getItem('invisible_wallet_address')
      if (addr) {
        isFirstSpend(addr).then(setIsFirstSpendNotice).catch(() => {})
      }
    }
  }, [step])
  const [txHash, setTxHash]           = useState<string | null>(null)
  /** The address the payment left: the spending account, told to a Veil Connect app. */
  const [paidFrom, setPaidFrom]       = useState<string | null>(null)
  /**
   * Set when another app opened this window through Veil Connect and asked
   * for this payment. It changes nothing about how the payment is made: it
   * only names the app on screen and tells it the hash afterwards.
   */
  const [connectPay, setConnectPay] = useState<PendingConnect | null>(null)
  const [connectTold, setConnectTold] = useState(false)
  useEffect(() => {
    const pending = readPending()
    if (pending?.request.type === 'pay') setConnectPay(pending)
  }, [])
  const connectMemoLocked =
    connectPay?.request.type === 'pay' && referenceMemo(connectPay.request.reference) !== null
  const connectAppName = connectPay ? getConnectApp(connectPay.appId, ALLOW_DEMO_APP)?.name ?? null : null
  // Tell the app as soon as the payment is through, so closing this window
  // early does not leave it waiting.
  useEffect(() => {
    if (step !== 'done' || !txHash || !paidFrom || !connectPay || connectPay.request.type !== 'pay' || connectTold) return
    // The fields can be edited after the hand-off. If what was sent is not
    // what the app asked for, say so instead of passing it off as its payment.
    const asked = connectPay.request
    const sentTo = (resolvedAddress ?? recipient).trim()
    const askedMemo = referenceMemo(asked.reference)
    const matches = sentTo === asked.to
      && Number(amount) === Number(asked.amount)
      && selectedAsset?.code === asked.asset
      // The reference is how the app's server knows whose payment this is.
      && (askedMemo === null || (memo.trim() === askedMemo && memoIsText))
    answer(connectPay, matches
      ? { ok: true, type: 'pay', hash: txHash, reference: asked.reference, network: getNetworkName(), from: paidFrom, memo: askedMemo }
      : { ok: false, error: 'refused', reason: 'A payment was sent, but not the one that was asked for.' })
    clearPending()
    setConnectTold(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, txHash, paidFrom, connectPay, connectTold])
  const [errorMsg, setErrorMsg]       = useState<string | null>(null)
  const [showPicker, setShowPicker]   = useState(false)

  // Who this wallet has actually paid, newest first. Derived from the activity
  // feed rather than the contact book: a contact you have never paid is not a
  // "recent recipient", and this needs no extra storage.
  const transactions = useActivityFeed()
  const recentRecipients = Array.from(
    new Set(transactions.filter((t) => t.type === 'sent').map((t) => t.counterparty)),
  ).slice(0, 3)
  const [showScanner, setShowScanner] = useState(false)
  const [hasCamera, setHasCamera]     = useState(false)
  const [imgError, setImgError]       = useState<string | null>(null)
  const [imgDecoding, setImgDecoding] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)

  const [assets, setAssets]               = useState<WalletAsset[]>([])
  const [selectedAsset, setSelectedAsset] = useState<WalletAsset | null>(null)
  const [showAssets, setShowAssets]       = useState(false)
  const [prices, setPrices]               = useState<Record<string, number | null>>({})
  const [lockedVault, setLockedVault] = useState<VaultDetails | null>(null)
  const [lockedVaultLedgerTime, setLockedVaultLedgerTime] = useState<number | null>(null)
  const [lockedVaultError, setLockedVaultError] = useState<string | null>(null)
  const { code: currencyCode, rate: fxRate } = useCurrency()

  // Send spends from the G spending account. Money of the same asset held by
  // the C wallet cannot be paid from here, so it is offered as a move first.
  // This matters most for a payment another app asked for (Veil Connect),
  // which opens this screen directly.
  const [walletHeld, setWalletHeld]   = useState<IssuedWalletAsset[]>([])
  const [isMoving, setIsMoving]       = useState(false)
  const [moveError, setMoveError]     = useState<string | null>(null)
  /** Bumped after a move so the balances below are read again. */
  const [balancesNonce, setBalancesNonce] = useState(0)

  useEffect(() => {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) return
    let active = true
    const wanted = requestedAsset ? [{ ...requestedAsset, balance: '0' }] : []
    readContractAssetBalances(addr, wanted)
      .then((held) => { if (active) setWalletHeld(movableWalletAssets(held)) })
      .catch(() => { /* a failed read offers nothing; it never invents a balance */ })
    return () => { active = false }
  }, [requestedAsset, balancesNonce])

  useEffect(() => {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) { router.replace('/lock'); return }

    if (typeof (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector !== 'undefined' || !!navigator.mediaDevices?.getUserMedia) {
      setHasCamera(true)
    }

    const signerPublicKey = walletSession.getItem('veil_signer_secret')
      ? Keypair.fromSecret(walletSession.getItem('veil_signer_secret')!).publicKey()
      : walletLocal.getItem('veil_signer_public_key') || null
    if (!signerPublicKey || !signerPublicKey.startsWith('G')) {
      const xlm: WalletAsset = { code: 'XLM', issuer: null, contractId: getNativeAssetContractId(), balance: '0' }
      setAssets([xlm])
      setSelectedAsset(xlm)
      return
    }
    const server = new Server(network.horizonUrl)
    server.loadAccount(signerPublicKey).then(account => {
      const list: WalletAsset[] = filterPlainAssetBalances(
        account.balances as unknown as HorizonBalanceEntry[],
      ).map(b => {
        if (b.asset_type === 'native') {
          // The reserve depends on how many trustlines, offers and data entries
          // this account holds, so it can only be known here, with the account
          // in hand.
          return {
            code: 'XLM',
            issuer: null,
            contractId: getNativeAssetContractId(),
            balance: b.balance,
            spendable: spendableNativeXlm(account),
          }
        }
        const issued = b as { asset_code: string; asset_issuer: string; balance: string }
        const asset  = new Asset(issued.asset_code, issued.asset_issuer)
        return {
          code: issued.asset_code,
          issuer: issued.asset_issuer,
          contractId: asset.contractId(network.networkPassphrase),
          balance: issued.balance,
        }
      })
      setAssets(list)
      // Keep whatever was selected across a reload (after a move); the first
      // load has nothing selected and takes the first asset.
      setSelectedAsset((prev) =>
        list.find((a) => prev && a.code === prev.code && a.issuer === prev.issuer) ?? list[0] ?? null,
      )
    }).catch(() => {
      const xlm: WalletAsset = { code: 'XLM', issuer: null, contractId: getNativeAssetContractId(), balance: '0' }
      setAssets([xlm])
      setSelectedAsset(xlm)
    })
  }, [router, balancesNonce])

  const walletOffer = walletBalanceToOffer(selectedAsset, walletHeld, amount)

  async function handleMoveFromWallet(asset: IssuedWalletAsset) {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) { router.replace('/lock'); return }
    setIsMoving(true)
    setMoveError(null)
    try {
      await moveAssetToSpending(asset, addr)
      setBalancesNonce((n) => n + 1)
    } catch (err: unknown) {
      // Closing the passkey prompt moved nothing; the offer simply stays.
      if (!isPasskeyCancellation(err)) {
        setMoveError(horizonErrorMessage(err) ?? passkeyErrorMessage(err))
      }
    } finally {
      setIsMoving(false)
    }
  }

  useEffect(() => { hydrateCurrency() }, [])
  useEffect(() => {
    if (assets.length === 0) return
    void fetchPrices(assets).then(setPrices)
  }, [assets])

  useEffect(() => {
    let active = true
    const contractId = localStorage.getItem(VAULT_STORAGE_KEY)
    if (!contractId) return

    const signerSecret = walletSession.getItem('veil_signer_secret')
      || walletLocal.getItem('veil_signer_secret')
    const signerAddress = signerSecret
      ? Keypair.fromSecret(signerSecret).publicKey()
      : walletLocal.getItem('veil_signer_public_key')
    if (!signerAddress) {
      setLockedVaultError('Could not identify the vault owner for this wallet.')
      return
    }

    fetchVaultDetails(contractId)
      .then(async (details) => {
        if (
          details.config.owner !== signerAddress
          || details.config.token !== getNativeAssetContractId()
        ) {
          throw new Error('The attached vault is not this wallet’s XLM vault.')
        }
        if (!active) return
        setLockedVault(details)
        try {
          const ledgerTime = await fetchLatestLedgerTimestamp()
          if (active) setLockedVaultLedgerTime(ledgerTime)
        } catch (cause: unknown) {
          if (active) setLockedVaultError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .catch((cause: unknown) => {
        if (active) setLockedVaultError(cause instanceof Error ? cause.message : String(cause))
      })

    return () => { active = false }
  }, [])

  // Select the requested asset by code AND issuer once balances are in. An
  // asset the wallet does not hold yet is still shown — at a zero balance, so
  // the form says plainly that it cannot be paid rather than switching the
  // payment to some other asset that shares the code.
  useEffect(() => {
    if (!requestedAsset || assets.length === 0) return
    const match = assets.find(a => a.code === requestedAsset.code && a.issuer === requestedAsset.issuer)
    if (match) { setSelectedAsset(match); return }
    const unheld: WalletAsset = {
      code: requestedAsset.code,
      issuer: requestedAsset.issuer,
      contractId: new Asset(requestedAsset.code, requestedAsset.issuer).contractId(network.networkPassphrase),
      balance: '0',
    }
    setAssets(prev => [...prev, unheld])
  }, [assets, requestedAsset])

  /**
   * Apply a scanned or uploaded QR value: a bare address, or a SEP-7 request
   * whose asset must resolve to an exact `code:issuer`. A refused request fills
   * in nothing — not even the address — and says why.
   */
  function applyPaymentRequest(value: string): boolean {
    const read = readPaymentRequest(value, getNetworkName(), assets)
    if (!read.ok) {
      setRequestError(read.reason)
      return false
    }
    setRequestError(null)
    const { prefill } = read
    setRecipient(prefill.destination)
    if (prefill.amount) setAmount(prefill.amount)
    if (prefill.memo) {
      setMemo(prefill.memo)
      setMemoType(prefill.memoType)
    }
    if (read.asset) {
      setRequestedAsset(read.asset)
    } else if (prefill.assetCode === undefined && value.trim().toLowerCase().startsWith('web+stellar:')) {
      // A SEP-7 request that names no asset is asking for native XLM.
      setRequestedAsset(null)
      const xlm = assets.find(a => a.code === 'XLM' && !a.issuer)
      if (xlm) setSelectedAsset(xlm)
    }
    return true
  }

  // ── QR image upload ─────────────────────────────────────────────────────────
  // Reads an image file, draws it to an offscreen canvas, and passes the
  // ImageData to BarcodeDetector. Falls back to a clear error if the browser
  // doesn't support BarcodeDetector or no QR is found in the image.
  const handleImageFile = async (file: File) => {
    setImgError(null)
    setImgDecoding(true)

    try {
      // Decode image into a bitmap
      const bitmap = await createImageBitmap(file)

      // Draw onto an offscreen canvas so BarcodeDetector can read it
      const canvas = document.createElement('canvas')
      canvas.width  = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()

      const BarcodeDetectorClass = (
        window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => { detect: (src: HTMLCanvasElement) => Promise<{ rawValue: string }[]> } }
      ).BarcodeDetector

      if (!BarcodeDetectorClass) {
        setImgError('QR image scan is not supported in this browser. Please type the address manually or use the camera scanner.')
        return
      }

      const detector = new BarcodeDetectorClass({ formats: ['qr_code'] })
      const codes = await detector.detect(canvas)

      if (codes.length === 0) {
        setImgError('No QR code found in the image. Try a clearer photo.')
        return
      }

      if (applyPaymentRequest(codes[0].rawValue.trim())) setImgError(null)
    } catch {
      setImgError('Could not read the image. Please try a different file.')
    } finally {
      setImgDecoding(false)
      // Reset file input so the same file can be re-selected if needed
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  function validateForm(): boolean {
    const isFederated = recipient.trim().includes('*')
    const validAddress = isFederated
      ? Boolean(resolvedAddress)
      : (recipient.startsWith('G') || recipient.startsWith('C')) && recipient.length === 56
    if (!validAddress) return false
    if (isNaN(parseFloat(amount)) || parseFloat(amount) <= 0) return false
    if (!selectedAsset) return false
    if (lockedAssetMismatch()) return false
    if (getLockedVaultAmount() > 0 && getAmountLimitMessage()) return false
    if (memo.trim() && validateMemo(memo, memoType) !== null) return false
    return true
  }

  function getLockedVaultAmount(): number {
    if (!selectedAsset || selectedAsset.code !== 'XLM' || selectedAsset.issuer !== null) return 0
    if (!lockedVault) return 0
    const balance = Number(lockedVault.balanceXlm ?? 0)
    const reserved = Number(lockedVault.reservedXlm ?? 0)
    return Math.max(
      Number.isFinite(balance) ? balance : 0,
      Number.isFinite(reserved) ? reserved : 0,
    )
  }

  function getLockedVaultSendExplanation(): string {
    if (!lockedVault) return 'The delay starts when you queue a withdrawal; manage it in Vault.'
    if (lockedVaultError) return `Vault timing could not be checked: ${lockedVaultError}`
    const pending = lockedVault.withdrawals
      .filter((withdrawal) => !withdrawal.cancelled && !withdrawal.executed)
      .sort((left, right) => left.unlockAt - right.unlockAt)
    if (pending.length > 0) {
      const next = pending[0]
      const destinationCopy = next.to === lockedVault.config.owner
        ? 'Execution returns those funds to this wallet.'
        : 'Execution sends those funds to the queued recipient, not this wallet.'
      return lockedVaultLedgerTime !== null && lockedVaultLedgerTime >= next.unlockAt
        ? `A queued withdrawal is executable, but its funds remain unavailable to Send until you execute it. ${destinationCopy}`
        : `${next.amountXlm} XLM is queued and locked until ${formatLocalDateTime(next.unlockAt)}; you must execute it after that time. ${destinationCopy}`
    }
    if (lockedVaultLedgerTime !== null) {
      const projectedUnlockAt = projectedUnlockTimestamp(
        lockedVaultLedgerTime,
        lockedVault.config.delaySeconds,
      )
      return `If you queue a withdrawal now, earliest reach is ${formatLocalDateTime(projectedUnlockAt)}.`
    }
    return 'The delay starts when you queue a withdrawal; manage it in Vault.'
  }

  function getAmountLimitMessage(): string | null {
    if (!selectedAsset) return null
    const lockedAmount = getLockedVaultAmount()
    return sendAmountLimitMessage({
      amount: Number(amount),
      spendable: maxSendable(selectedAsset),
      lockedAmount,
      assetCode: selectedAsset.code,
      lockedExplanation: lockedAmount > 0 ? getLockedVaultSendExplanation() : undefined,
    })
  }

  /**
   * A locked handoff may only be paid in the asset it named. Checked at
   * validation and again at send, so no path builds the transaction in another
   * asset.
   */
  function lockedAssetMismatch(): boolean {
    if (!assetLocked || !requestedAsset) return false
    return !selectedAsset
      || selectedAsset.code !== requestedAsset.code
      || selectedAsset.issuer !== requestedAsset.issuer
  }

  async function handleSend() {
    if (getLockedVaultAmount() > 0) {
      const amountLimitMessage = getAmountLimitMessage()
      if (amountLimitMessage) {
        setErrorMsg(amountLimitMessage)
        setStep('form')
        return
      }
    }
    beginTx()
    setStep('signing')
    setErrorMsg(null)
    try {
      if (lockedAssetMismatch()) {
        setErrorMsg(`This payment can only be made in ${requestedAsset?.code ?? 'the requested asset'}.`)
        setStep('error')
        return
      }
      if (memo.trim()) {
        const memoErr = validateMemo(memo, memoType)
        if (memoErr) {
          setErrorMsg(memoErr)
          setStep('error')
          return
        }
      }

      const signerSecret = walletSession.getItem('veil_signer_secret')
        || walletLocal.getItem('veil_signer_secret')
      if (!signerSecret) {
        setErrorMsg('Signing key not found. Return to dashboard and tap "Fund wallet" to set up a fee-payer.')
        setStep('error')
        return
      }
      const feePayerKp = Keypair.fromSecret(signerSecret)

      const keyId = walletLocal.getItem('invisible_wallet_key_id')
      if (!keyId) throw new Error('No passkey found. Please register the wallet first.')
      if (keyId !== 'recovery') {
        const normalized = keyId.replace(/-/g, '+').replace(/_/g, '/')
        const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
        const credIdBin = atob(padded)
        const credId    = Uint8Array.from(credIdBin, c => c.charCodeAt(0))
        const challenge = crypto.getRandomValues(new Uint8Array(32))
        const assertion = await navigator.credentials.get({
          publicKey: {
            challenge,
            allowCredentials: [{ id: credId, type: 'public-key' }],
            userVerification: 'required',
          },
        })
        if (!assertion) throw new Error('Passkey verification was cancelled.')
      }

      const horizonServer = new Server(network.horizonUrl)
      const destination = resolvedAddress ?? recipient

      if (destination.startsWith('G') && destination.length === 56) {
        const account = await loadPayingAccount(() => horizonServer.loadAccount(feePayerKp.publicKey()))
        const builder = new TransactionBuilder(account, {
          fee: inclusionFee(),
          networkPassphrase: network.networkPassphrase,
        })
          .addOperation(Operation.payment({
            destination: destination,
            // The asset exactly as selected — code and issuer — never re-derived
            // from the code alone.
            asset: selectedAsset?.issuer
              ? new Asset(selectedAsset.code, selectedAsset.issuer)
              : Asset.native(),
            amount,
          }))
          // #704: attach the memo (with its kind) on review-confirmed submit;
          // without it, exchange deposits arrive uncredited.
          .addMemo(memo.trim() ? buildStellarMemo(memo, memoType) ?? Memo.none() : Memo.none())
        // No deadline here. It is set last, just before build(), so the fee
        // lookup below cannot use up the time the transaction has to land.

        // The Veil fee, appended after the user's own payment so theirs applies
        // first — if the balance only covers one of them, the one they asked for
        // is the one that happens, and the whole transaction fails rather than
        // taking a fee for a payment that did not go out.
        //
        // Only on this branch. The Soroban path below is a single `transfer`
        // invocation, and a Stellar transaction may carry at most one Soroban
        // operation, so there is nowhere to put a second payment there.
        //
        // Affordability is checked before the op is added rather than after the
        // submission fails: `tx_insufficient_balance` on a send the user could
        // afford, caused by a fee they never asked for, is the worst outcome
        // available. Unaffordable means no fee, not a blocked payment.
        const feeAsset = selectedAsset?.issuer ? selectedAsset.code : 'XLM'
        const platformFee = await fetchPlatformFee(feeAsset, Number(amount))
        if (platformFee) {
          const held = account.balances.find((b) =>
            platformFee.assetIssuer === null
              ? b.asset_type === 'native'
              : 'asset_code' in b
                && b.asset_code === platformFee.assetCode
                && 'asset_issuer' in b
                && b.asset_issuer === platformFee.assetIssuer,
          )
          // XLM is not spendable down to zero: the network locks 1 XLM for the
          // account plus 0.5 for every trustline it holds, and a transaction
          // that would breach that is rejected outright with
          // `tx_insufficient_balance`. Comparing against the raw balance is how
          // a fee nobody asked for kills the payment they did — exactly what
          // the note above says must not happen. Issued assets have no reserve,
          // so for those the balance is the balance.
          const available = platformFee.assetIssuer === null
            ? Number(spendableNativeXlm(account))
            : held ? Number(held.balance) : 0
          if (available >= Number(amount) + Number(platformFee.amount)) {
            builder.addOperation(Operation.payment({
              destination: platformFee.destination,
              asset: platformFee.assetIssuer
                ? new Asset(platformFee.assetCode, platformFee.assetIssuer)
                : Asset.native(),
              amount: platformFee.amount,
            }))
          }
        }

        await applyTxDeadline(builder, horizonServer)
        const tx = builder.build()
        tx.sign(feePayerKp)
        const result = await horizonServer.submitTransaction(tx)
        setPaidFrom(feePayerKp.publicKey())
        setTxHash(result.hash)
        // TODO(#1003): remove platform limitation call when multi-origin contract ships
        markFirstSpendCompleted(walletSession.getItem('invisible_wallet_address') || walletLocal.getItem('invisible_wallet_address'))
      } else {
        const rpcServer     = new SorobanRpc.Server(network.rpcUrl)
        const feePayerAcct  = await rpcServer.getAccount(feePayerKp.publicKey())
        const sacContract   = new Contract(selectedAsset?.contractId ?? getNativeAssetContractId())
        const amountStroops = BigInt(Math.round(parseFloat(amount) * 10_000_000))

        const tx = new TransactionBuilder(feePayerAcct, {
          fee: inclusionFee(),
          networkPassphrase: network.networkPassphrase,
        })
          .addOperation(sacContract.call(
            'transfer',
            nativeToScVal(feePayerKp.publicKey(), { type: 'address' }),
            nativeToScVal(destination,            { type: 'address' }),
            nativeToScVal(amountStroops,          { type: 'i128' }),
          ))
          // The memo rides on this path too. It used to be dropped here, so a
          // payment to a contract address lost the reference it was sent with.
          .addMemo(memo.trim() ? buildStellarMemo(memo, memoType) ?? Memo.none() : Memo.none())
          .setTimeout(TX_VALID_SECONDS)
          .build()

        const sim = await rpcServer.simulateTransaction(tx)
        if (SorobanRpc.Api.isSimulationError(sim)) {
          throw new Error(`Simulation failed: ${sim.error}`)
        }
        const assembled = SorobanRpc.assembleTransaction(tx, sim).build()
        assembled.sign(feePayerKp)

        const sendResult = await rpcServer.sendTransaction(assembled)
        if (sendResult.status === 'ERROR') {
          throw new Error(`Transaction rejected: ${sendResult.errorResult?.toXDR('base64') ?? 'unknown'}`)
        }
        // Waits a little longer than the transaction is valid, so "not seen"
        // means it did not happen.
        for (let i = 0; i < TX_VALID_SECONDS + 15; i++) {
          const result = await rpcServer.getTransaction(sendResult.hash)
          if (result.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
            if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
              throw new Error(`Transaction failed: ${result.status}`)
            }
            break
          }
          await new Promise(r => setTimeout(r, 1_000))
        }
        setPaidFrom(feePayerKp.publicKey())
        setTxHash(sendResult.hash)
        // TODO(#1003): remove platform limitation call when multi-origin contract ships
        markFirstSpendCompleted(walletSession.getItem('invisible_wallet_address') || walletLocal.getItem('invisible_wallet_address'))
      }

      setStep('done')
    } catch (err: unknown) {
      // Closing the passkey sheet (or letting it time out) puts the user back
      // on the form with their details intact. Nothing was submitted.
      if (isPasskeyCancellation(err)) {
        setErrorMsg(null)
        setStep('form')
        return
      }
      // Horizon first: it rejects every failed transaction with a 400, so the
      // only thing `passkeyErrorMessage` could say about one was "Request
      // failed with status code 400". The reason is in the response body.
      setErrorMsg(horizonErrorMessage(err) ?? passkeyErrorMessage(err))
      setStep('error')
    } finally {
      endTx()
    }
  }

  const amtNum = parseFloat(amount)
  const unitUsd = selectedAsset ? (prices[assetKey(selectedAsset)] ?? null) : null
  const fiatLabel =
    unitUsd != null && Number.isFinite(amtNum) && amtNum > 0
      ? `≈ ${formatFiat(amtNum * unitUsd, currencyCode, fxRate)}`
      : '\u00a0'
  const feeXlm = (Number(inclusionFee()) / 10_000_000).toFixed(7)

  return (
    <div className="wallet-shell">
      <Nav onBack={() => router.back()} title="VEIL" />

      <main className="wallet-main wallet-main--wide">
        <div style={{ marginBottom: '1.75rem' }}>
          <PageHeader eyebrow="Transfer" title="Send money" />
          {connectAppName && connectPay?.request.type === 'pay' && step !== 'done' && (
            <p className="card" style={{ fontSize: '0.85rem', padding: '0.75rem 1rem' }}>
              {connectAppName} asked for this payment (reference {connectPay.request.reference}). Check the address and the amount before you confirm.
            </p>
          )}
        </div>

        {/* Entry to the #716 private-send flow. Flag-gated and testnet-only
            like every privacy surface; the screen it opens states plainly
            what a private send does and does not promise. */}
        {step === 'form' && isPrivacyEnabled() && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0.75rem 1rem',
              borderRadius: '0.75rem',
              background: 'rgba(0,167,181,0.08)',
              border: '1px solid rgba(0,167,181,0.25)',
              marginBottom: '1.25rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Shield size={16} color="var(--teal)" />
              <span style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.85)' }}>
                Try the private-payments preview?
              </span>
            </div>
            <button
              type="button"
              onClick={() => router.push(`/privacy/send${recipient ? `?to=${encodeURIComponent(recipient)}` : ''}`)}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--teal)',
                fontSize: '0.8125rem',
                fontWeight: 600,
                cursor: 'pointer',
                padding: '0.25rem 0.5rem',
              }}
            >
              Private Send →
            </button>
          </div>
        )}

        {step === 'form' && (
          <div className="vw-send-stage vw-row vw-row--first" style={{ alignItems: 'flex-start' }}>
            <div className="vw-sendcol">

            {requestError && (
              <p role="alert" style={{ fontSize: '0.8125rem', color: 'var(--teal)', lineHeight: 1.5 }}>
                Payment request refused. {requestError}
              </p>
            )}

            {walletOffer && (
              <div className="card" style={{ padding: '0.875rem 1rem' }}>
                <p style={{ fontSize: '0.8125rem', lineHeight: 1.5, marginBottom: '0.625rem' }}>
                  You have {walletOffer.balance} {walletOffer.code} in your wallet address. Move it to your spending wallet to pay with it. You will be asked for your passkey.
                </p>
                {moveError && (
                  <p role="alert" style={{ fontSize: '0.75rem', color: 'var(--teal)', lineHeight: 1.5, marginBottom: '0.625rem' }}>
                    {moveError}
                  </p>
                )}
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void handleMoveFromWallet(walletOffer)}
                  disabled={isMoving}
                  style={{ fontSize: '0.875rem', padding: '0.625rem 1.25rem', width: 'auto' }}
                >
                  {isMoving
                    ? <div className="spinner" style={{ width: '14px', height: '14px' }} />
                    : `Move ${walletOffer.balance} ${walletOffer.code}`}
                </button>
              </div>
            )}

            <div>
              <div className="vw-fieldlabel">Asset</div>
              <button
                type="button"
                className="vw-assetcard"
                onClick={() => !assetLocked && assets.length > 1 && setShowAssets((open) => !open)}
                aria-expanded={!assetLocked && assets.length > 1 ? showAssets : undefined}
                aria-haspopup={!assetLocked && assets.length > 1 ? 'listbox' : undefined}
              >
                <span className="vw-assetcard__left">
                  <span className="vw-send-swap" key={selectedAsset ? assetKey(selectedAsset) : 'none'}>
                    <span className="vw-avatar">{selectedAsset?.code.slice(0, 1) ?? '?'}</span>
                    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                      <span style={{ fontSize: 15, fontWeight: 600 }}>{selectedAsset?.code ?? '—'}</span>
                      <span className="vw-meta">
                        {selectedAsset
                          // "Available" said the balance, which for XLM is not
                          // available: part of it is locked as the reserve.
                          ? `${maxSendable(selectedAsset).toFixed(4)} available${selectedAsset.issuer ? ` · ${shortIssuer(selectedAsset.issuer)}` : ''}`
                          : 'Loading…'}
                      </span>
                    </span>
                  </span>
                </span>
                {!assetLocked && assets.length > 1 && (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: 'rgba(246,247,248,0.4)' }}>
                    <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                )}
              </button>
              {assetLocked && requestedAsset && (
                <p className="vw-meta" style={{ marginTop: 8 }}>
                  This cash-out is priced in {requestedAsset.code} and can only be paid in {requestedAsset.code}.
                </p>
              )}
              {showAssets && !assetLocked && assets.length > 1 && (
                <div className="vw-assetlist" role="listbox" aria-label="Select asset">
                  {assets.map((a) => (
                    <button
                      key={assetKey(a)}
                      type="button"
                      role="option"
                      aria-selected={selectedAsset ? assetKey(a) === assetKey(selectedAsset) : false}
                      onClick={() => { setSelectedAsset(a); setShowAssets(false) }}
                    >
                      <span className="vw-assetcard__left">
                        <span className="vw-avatar">{a.code.slice(0, 1)}</span>
                        <span>
                          <span style={{ display: 'block', fontSize: 15, fontWeight: 600 }}>{a.code}</span>
                          <span className="vw-meta">
                            {parseFloat(a.balance).toFixed(4)}{a.issuer ? ` · ${shortIssuer(a.issuer)}` : ''}
                          </span>
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="send-amount" className="vw-fieldlabel">Amount</label>
              <div className="vw-amountcard">
                <input
                  id="send-amount"
                  className="vw-amountinput"
                  type="number"
                  placeholder="0"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  min="0"
                  step="0.0000001"
                  aria-label={`Amount in ${selectedAsset?.code ?? 'asset'}`}
                />
                <div className="vw-amountsub">{fiatLabel}</div>
                <div className="vw-amountfoot">
                  <span className="vw-amountbal">
                    {selectedAsset ? `Balance ${parseFloat(selectedAsset.balance).toFixed(2)} ${selectedAsset.code}` : ''}
                    {selectedAsset && parseFloat(selectedAsset.balance) - maxSendable(selectedAsset) > 0.00001
                      // Naming the locked part, because otherwise the two
                      // numbers on this screen simply disagree.
                      ? ` · ${(parseFloat(selectedAsset.balance) - maxSendable(selectedAsset)).toFixed(2)} reserved`
                      : ''}
                  </span>
                  <span className="vw-chips">
                    {[0.25, 0.5, 0.75].map((f) => (
                      <button
                        key={f}
                        type="button"
                        className="vw-amountchip"
                        onClick={() => {
                          if (!selectedAsset) return
                          // A share of what can be sent, not a share of what
                          // is held: 75% of a balance that is 70% reserve is a
                          // transaction the network refuses.
                          const bal = maxSendable(selectedAsset)
                          if (!Number.isFinite(bal)) return
                          setAmount((Math.floor(bal * f * 1e7) / 1e7).toString())
                        }}
                      >
                        {f * 100}%
                      </button>
                    ))}
                    <button
                      type="button"
                      className="vw-amountchip"
                      onClick={() => {
                        if (!selectedAsset) return
                        const max = maxSendable(selectedAsset)
                        setAmount((Math.floor(max * 1e7) / 1e7).toString())
                      }}
                    >
                      Max
                    </button>
                  </span>
                </div>
                {getAmountLimitMessage() && (
                  <p
                    role={getLockedVaultAmount() > 0 ? 'alert' : 'note'}
                    style={{
                      color: getLockedVaultAmount() > 0 ? '#e5484d' : 'rgba(246,247,248,0.55)',
                      fontSize: '0.75rem',
                      lineHeight: 1.4,
                      margin: '0.5rem 0 0',
                    }}
                  >
                    {getAmountLimitMessage()}
                  </p>
                )}
                {lockedVault && getLockedVaultAmount() > 0 && selectedAsset?.code === 'XLM' && !selectedAsset.issuer && (
                  <p
                    role="note"
                    style={{ color: 'rgba(246,247,248,0.55)', fontSize: '0.75rem', lineHeight: 1.4, margin: '0.5rem 0 0' }}
                  >
                    {Number(lockedVault.reservedXlm) > 0
                      ? `${lockedVault.reservedXlm} XLM is queued and locked in your vault and is not included in this spendable balance.`
                      : `${lockedVault.balanceXlm} XLM is locked in your vault and is not included in this spendable balance.`}{' '}
                    {getLockedVaultSendExplanation()}{' '}
                    {' '}<a href="/vault">Manage withdrawals in Vault</a>.
                  </p>
                )}
                {lockedVaultError && !lockedVault && (
                  <p role="alert" style={{ color: '#e5484d', fontSize: '0.75rem', lineHeight: 1.4, margin: '0.5rem 0 0' }}>
                    Could not read the attached vault: {lockedVaultError}. Send uses only the currently loaded wallet-account balance.
                  </p>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="send-recipient" className="vw-fieldlabel">To</label>
              <div className="vw-recipientcard">
                <input
                  id="send-recipient"
                  className="input-field mono"
                  type="text"
                  placeholder="G… or C…"
                  value={recipient}
                  onChange={e => { setRecipient(e.target.value.trim()); setImgError(null); setRequestError(null) }}
                  autoComplete="off"
                  spellCheck={false}
                  style={{ flex: 1 }}
                />
                {hasCamera && (
                  <button
                    type="button"
                    className="vw-roundbtn"
                    onClick={() => setShowScanner(true)}
                    aria-label="Scan QR code with camera"
                    title="Scan QR code with camera"
                  >
                    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                      <rect x="2" y="2" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                      <rect x="12" y="2" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                      <rect x="2" y="12" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                      <rect x="4" y="4" width="2" height="2" fill="currentColor"/>
                      <rect x="14" y="4" width="2" height="2" fill="currentColor"/>
                      <rect x="4" y="14" width="2" height="2" fill="currentColor"/>
                      <path d="M12 12h2v2h-2zM14 14h2v2h-2zM16 12h2v2h-2zM12 16h4v2h-4z" fill="currentColor"/>
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  className="vw-roundbtn"
                  onClick={() => setShowPicker(true)}
                  aria-label="Choose from contacts"
                  title="Choose from contacts"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"/>
                    <circle cx="9" cy="7" r="4" stroke="currentColor" strokeWidth="1.75"/>
                    <path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"/>
                  </svg>
                </button>
                <button
                  type="button"
                  className="vw-roundbtn"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Upload QR code image"
                  title="Upload a QR code image from your device"
                  disabled={imgDecoding}
                >
                  <span className="vw-send-swap" key={imgDecoding ? 'busy' : 'idle'}>
                    {imgDecoding ? (
                      <div className="spinner spinner-light" style={{ width: 16, height: 16 }} />
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                        <path d="M3 13v3a1 1 0 001 1h12a1 1 0 001-1v-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                        <path d="M10 3v9M7 6l3-3 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                      </svg>
                    )}
                  </span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={e => {
                    const file = e.target.files?.[0]
                    if (file) handleImageFile(file)
                  }}
                />
              </div>
              {isResolvingName && (
                <p className="vw-meta" style={{ marginTop: '6px' }}>Resolving federation address…</p>
              )}
              {resolvedAddress && (
                <p className="vw-meta" style={{ marginTop: '6px', color: 'var(--teal)' }}>
                  ✓ Resolves to: {resolvedAddress.slice(0, 8)}…{resolvedAddress.slice(-8)}
                </p>
              )}
              {nameResolutionError && (
                <p className="vw-meta" style={{ marginTop: '6px', color: 'var(--coral)' }}>
                  ⚠ {nameResolutionError}
                </p>
              )}
              {imgError && (
                <p style={{ fontSize: '0.75rem', color: 'var(--teal)', marginTop: '0.375rem', lineHeight: 1.4 }}>
                  {imgError}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="send-memo" className="vw-fieldlabel">Memo · optional</label>
              <input
                id="send-memo"
                className="input-field"
                type="text"
                placeholder="Add a note for the recipient"
                value={memo}
                onChange={e => setMemo(e.target.value)}
                // A reference another app put here is how it finds the payment.
                // Editing it would send money the app could not match.
                readOnly={connectMemoLocked}
                aria-invalid={memoFieldError ? true : undefined}
                aria-describedby={memoFieldError ? 'send-memo-error' : undefined}
              />
              {memoFieldError && (
                <p
                  id="send-memo-error"
                  role="alert"
                  style={{ fontSize: '0.75rem', color: '#e5484d', marginTop: '0.375rem', lineHeight: 1.4 }}
                >
                  {memoFieldError}
                </p>
              )}
            </div>

            <div className="vw-feerow">
              <span className="vw-feerow__label">Network fee</span>
              <span className="vw-feerow__value">{feeXlm} XLM · paid by fee-payer</span>
            </div>

            <div className="vw-sendcta">
              <button
                className="btn-gold"
                onClick={() => setStep('confirm')}
                disabled={!validateForm()}
              >
                Review &amp; sign with passkey
              </button>
            </div>
            </div>

            <div className="vw-swapside">
              <div className="vw-panel" style={{ padding: '24px 26px' }}>
                <div className="vw-label">Summary</div>
                <div className="vw-sumrow">
                  <span>They receive</span>
                  <strong>{amount ? `${amount} ${selectedAsset?.code ?? ''}` : '—'}</strong>
                </div>
                <div className="vw-sumrow">
                  <span>Debited</span>
                  <strong className="font-mono">{amount ? `${amount} ${selectedAsset?.code ?? ''}` : '—'}</strong>
                </div>
                <div className="vw-sumrow vw-sumrow--last">
                  <span>Remaining</span>
                  <strong className="font-mono">
                    {selectedAsset && amount && Number.isFinite(parseFloat(amount))
                      ? `${Math.max(0, parseFloat(selectedAsset.balance) - parseFloat(amount)).toFixed(4)} ${selectedAsset.code}`
                      : '—'}
                  </strong>
                </div>
              </div>

              <div className="vw-panel" style={{ padding: '8px 26px 16px' }}>
                <div className="vw-label" style={{ padding: '18px 0 4px' }}>Recent recipients</div>
                {recentRecipients.length === 0 ? (
                  <p style={{ fontSize: '13px', color: 'rgba(246,247,248,0.4)', padding: '12px 0' }}>
                    Nobody yet. People you send to will appear here.
                  </p>
                ) : recentRecipients.map((addr) => (
                  <button
                    key={addr}
                    type="button"
                    className="vw-listrow"
                    style={{ padding: '13px 0' }}
                    onClick={() => setRecipient(addr)}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '13px', minWidth: 0 }}>
                      <span className="vw-avatar">{addr.slice(0, 1)}</span>
                      <span className="vw-meta">{addr.slice(0, 6)}…{addr.slice(-6)}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 'confirm' && (
          <div className="vw-send-stage" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div className="card">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <Row label="To"      value={recipient.includes('*') ? recipient : `${recipient.slice(0, 8)}...${recipient.slice(-8)}`} mono />
                {resolvedAddress && (
                  <Row label="Resolved Address" value={`${resolvedAddress.slice(0, 8)}...${resolvedAddress.slice(-8)}`} mono />
                )}
                <Row label="Amount"  value={`${amount} ${selectedAsset?.code ?? 'XLM'}`} mono />
                {selectedAsset?.issuer && (
                  <Row
                    label="Issuer"
                    value={issuerLabel(selectedAsset.code, selectedAsset.issuer)}
                    mono
                  />
                )}
                {memo && <Row label="Memo" value={memoType ? `${memo} (${memoType})` : memo} />}
                <Row label="Network" value={network.displayName} />
                <Row label="Auth"    value="Passkey (WebAuthn)" />
              </div>
            </div>
            {/* TODO(#1003): remove platform limitation warning when multi-origin contract ships */}
            {isFirstSpendNotice && (
              <div
                id="first-spend-limitation-notice"
                role="note"
                style={{
                  fontSize: '0.8125rem',
                  lineHeight: 1.5,
                  color: 'var(--gold)',
                  backgroundColor: 'rgba(212, 175, 55, 0.08)',
                  border: '1px solid rgba(212, 175, 55, 0.25)',
                  borderRadius: 10,
                  padding: '0.75rem 1rem',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '0.5rem',
                }}
              >
                <span>{FIRST_SPEND_LIMITATION_MESSAGE}</span>
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <button className="btn-gold" onClick={handleSend}>
                Confirm &amp; sign
              </button>
              <button className="btn-ghost" onClick={() => setStep('form')}>
                Edit
              </button>
            </div>
          </div>
        )}

        {step === 'signing' && (
          <div className="card vw-send-stage" style={{ textAlign: 'center' }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '1rem' }}>
              <div className="spinner spinner-light" />
            </div>
            <p style={{ fontWeight: 500 }}>Waiting for passkey…</p>
            <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.4)', marginTop: '0.5rem' }}>
              Approve the prompt to authorise the transfer
            </p>
          </div>
        )}

        {step === 'done' && (
          <div className="card vw-send-stage" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', textAlign: 'center' }}>
            <svg width="40" height="40" viewBox="0 0 40 40" fill="none" style={{ margin: '0 auto' }}>
              <circle cx="20" cy="20" r="19" stroke="var(--teal)" strokeWidth="1.5"/>
              <path d="M13 20.5l5 5 9-9" stroke="var(--teal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            <div>
              <p style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontStyle: 'italic', fontSize: '1.25rem' }}>
                Sent successfully
              </p>
              {txHash && (
                <p style={{ fontSize: '0.75rem', color: 'rgba(246,247,248,0.35)', fontFamily: 'Inconsolata, monospace', marginTop: '0.5rem', wordBreak: 'break-all' }}>
                  {txHash.slice(0, 20)}...
                </p>
              )}
            </div>
            {connectAppName ? (
              <button className="btn-gold" onClick={() => { try { window.close() } catch { /* stays open */ } router.push('/dashboard') }}>
                Back to {connectAppName}
              </button>
            ) : (
              <button className="btn-gold" onClick={() => router.push('/dashboard')}>
                Done
              </button>
            )}
          </div>
        )}

        {step === 'error' && (
          <div className="card vw-send-stage" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', textAlign: 'center' }}>
            <svg width="40" height="40" viewBox="0 0 40 40" fill="none" style={{ margin: '0 auto' }}>
              <circle cx="20" cy="20" r="19" stroke="var(--teal)" strokeWidth="1.5" opacity="0.5"/>
              <path d="M14 14l12 12M26 14l-12 12" stroke="var(--teal)" strokeWidth="2" strokeLinecap="round"/>
            </svg>
            <div>
              <p style={{ fontWeight: 500 }}>Transaction failed</p>
              <p style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.4)', marginTop: '0.5rem' }}>
                {errorMsg}
              </p>
            </div>
            <button className="btn-ghost" onClick={() => setStep('form')}>
              Try again
            </button>
          </div>
        )}
      </main>

      {showPicker && (
        <ContactPicker
          onSelect={contact => { setRecipient(contact.address); setShowPicker(false) }}
          onClose={() => setShowPicker(false)}
        />
      )}

      {showScanner && (
        <QrScanner
          onScan={value => {
            // Close on refusal too: the reason is shown on the form, and a
            // scanner left open would keep re-reading the same bad code.
            applyPaymentRequest(value)
            setShowScanner(false)
          }}
          onClose={() => setShowScanner(false)}
        />
      )}

    </div>
  )
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
      <span style={{ fontSize: '0.8125rem', color: 'rgba(246,247,248,0.4)', flexShrink: 0 }}>{label}</span>
      <span style={{
        fontSize: '0.875rem',
        fontFamily: mono ? 'Inconsolata, monospace' : 'Inter, sans-serif',
        fontVariantNumeric: 'tabular-nums',
        textAlign: 'right',
        wordBreak: 'break-all',
      }}>
        {value}
      </span>
    </div>
  )
}
