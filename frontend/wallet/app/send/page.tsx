'use client'

import { openActivityFeed, useActivityFeed } from '@/lib/activityFeed'
import { recentlyPaid } from '@/lib/recentlyPaid'
import { inclusionFee } from '@/lib/fees'
import { maxSendable as libMaxSendable } from '@/lib/sendable'
import { Pending, TokenIcon } from '@/components/ui/primitives'
import { Job, Stage, TxLink, WholeAddress } from '@/components/ui/Job'
import { Shout } from '@/components/defi/Shout'
import { AssetMenu } from '@/components/AssetMenu'
import { useContacts } from '@/components/useContacts'
import { ChevronDown } from 'lucide-react'
import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { resolveFederation } from '@/lib/federation'

import {
  Keypair, TransactionBuilder, BASE_FEE, Asset, Operation, Memo,
  Contract, rpc as SorobanRpc, nativeToScVal, Horizon,
} from '@stellar/stellar-sdk'
import { fetchPlatformFee, type PlatformFee } from '@/lib/platformFee'
import { shortAddress } from '@/lib/about'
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
import { forgetMoved, homeOf } from '@/lib/homeSnapshot'
import { horizonErrorMessage, loadPayingAccount } from '@/lib/horizonError'
import { filterPlainAssetBalances, type HorizonBalanceEntry } from '@/lib/lpPositions'
import { spendableNativeXlm } from '@/lib/reserves'
import { validateMemoText } from '@/lib/memo'

import { getNativeAssetContractId, getNetwork, getNetworkName } from '@/lib/network'
import { beginTx, endTx } from '@/lib/txState'
import { takeLinkOut } from '@/lib/linkInAddress'
import { submitClassic } from '@/lib/submitClassic'
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { TX_VALID_SECONDS, applyTxDeadline } from '@/lib/txValidity'
import { fetchPrices } from '@/lib/fetchPrice'
import { formatFiat, hydrateCurrency, useCurrency } from '@/lib/currency'
import { isPrivacyEnabled } from '@/lib/privacy/config'
import { getConnectApp, referenceMemo, type PendingConnect } from '@/lib/connect'
import { ALLOW_DEMO_APP, answer, clearPending, markSent, readPending, writePending } from '@/lib/connectWindow'
import { readContractAssetBalances } from '@/lib/contractAssets'
import { movableWalletAssets, walletBalanceToOffer, type IssuedWalletAsset } from '@/lib/moveFromWallet'
import { moveAssetToSpending } from '@/lib/moveToSpending'
// TODO(#1003): remove platform limitation warning when multi-origin contract ships
import {
  FIRST_SPEND_LIMITATION_MESSAGE,
  isFirstSpend,
  markFirstSpendCompleted,
} from '@/lib/platformLimitation'
import { formatTokenAmount, formatTxAmount } from '@/lib/formatTxAmount'

const network = getNetwork()

type Step = 'form' | 'confirm' | 'signing' | 'done' | 'unconfirmed' | 'error'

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

/** How long to wait before the balances are read again by themselves, after one failed read and after two. */
const READ_AGAIN_MS = [3_000, 8_000]

function assetKey(a: WalletAsset): string {
  return a.issuer ? `${a.code}:${a.issuer}` : a.code
}

/** The page's assets carry the reserve-adjusted figure; the arithmetic lives in lib. */
function maxSendable(asset: WalletAsset): number {
  return libMaxSendable(asset, inclusionFee())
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
  /** Veil's own fee for this payment, or null when there is none. Undefined while it is being asked for. */
  const [veilFee, setVeilFee]         = useState<PlatformFee | null>()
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
    if (pending?.request.type === 'pay' && !pending.sent) setConnectPay(pending)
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
  const { contacts } = useContacts()

  const recentRecipients = recentlyPaid(useActivityFeed())
  const [showScanner, setShowScanner] = useState(false)
  const [hasCamera, setHasCamera]     = useState(false)
  const [imgError, setImgError]       = useState<string | null>(null)
  const [imgDecoding, setImgDecoding] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)

  const [assets, setAssets]               = useState<WalletAsset[]>([])
  const [selectedAsset, setSelectedAsset] = useState<WalletAsset | null>(null)
  const [showAssets, setShowAssets]       = useState(false)
  // The asset card, so the picker can hand focus back to it when it closes.
  const assetTriggerRef = useRef<HTMLButtonElement>(null)
  const [prices, setPrices]               = useState<Record<string, number | null>>({})
  const { code: currencyCode, rate: fxRate } = useCurrency()

  // Send spends from the G spending account. Money of the same asset held by
  // the C wallet cannot be paid from here, so it is offered as a move first.
  // This matters most for a payment another app asked for (Veil Connect),
  // which opens this screen directly.
  const [walletHeld, setWalletHeld]   = useState<IssuedWalletAsset[]>([])
  const [isMoving, setIsMoving]       = useState(false)
  const [moveError, setMoveError]     = useState<string | null>(null)
  /** Bumped after a move, or a failed read, so the balances below are read again. */
  const [balancesNonce, setBalancesNonce] = useState(0)
  /** The balances could not be read. What is shown is then what Home last read, or nothing. */
  const [unread, setUnread]           = useState<'old' | 'none' | null>(null)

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
    // What Home last read, for when this screen is the first to open.
    openActivityFeed(addr, homeOf(addr).activity ?? [])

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
    let current = true
    let again: ReturnType<typeof setTimeout> | undefined
    /** The first asset, unless one is picked already and still there. */
    const show = (list: WalletAsset[]) => {
      setAssets(list)
      setSelectedAsset((prev) =>
        list.find((a) => prev && a.code === prev.code && a.issuer === prev.issuer) ?? list[0] ?? null,
      )
    }
    const server = new Server(network.horizonUrl)
    server.loadAccount(signerPublicKey).then(account => {
      if (!current) return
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
      setUnread(null)
      show(list)
    }).catch((error: unknown) => {
      if (!current) return
      // The account is not on Stellar yet, so it holds nothing.
      if ((error as { response?: { status?: number } } | null)?.response?.status === 404) {
        setUnread(null)
        show([{ code: 'XLM', issuer: null, contractId: getNativeAssetContractId(), balance: '0' }])
        return
      }
      // Stellar did not answer. That says nothing of what the account holds, so nothing is said to be missing.
      const last = homeOf(addr)
      const known = last.spending === signerPublicKey && last.spendingAssets !== null && last.spendingXlm !== null
      setUnread(known ? 'old' : 'none')
      if (known) {
        show([
          ...last.spendingAssets!.filter((a) => a.issuer).map((a) => ({
            code: a.code,
            issuer: a.issuer ?? null,
            contractId: new Asset(a.code, a.issuer!).contractId(network.networkPassphrase),
            balance: a.balance,
          })),
          { code: 'XLM', issuer: null, contractId: getNativeAssetContractId(), balance: last.spendingXlm!.toFixed(7) },
        ])
      }
      if (balancesNonce < READ_AGAIN_MS.length) again = setTimeout(() => setBalancesNonce((n) => n + 1), READ_AGAIN_MS[balancesNonce])
    })
    return () => {
      current = false
      clearTimeout(again)
    }
  }, [router, balancesNonce])

  const walletOffer = walletBalanceToOffer(selectedAsset, walletHeld, amount)

  async function handleMoveFromWallet(asset: IssuedWalletAsset) {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) { router.replace('/lock'); return }
    setIsMoving(true)
    setMoveError(null)
    try {
      await moveAssetToSpending(asset, addr)
      forgetMoved(addr, asset)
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

  // Asked for before the payment is confirmed, so that the fee is on the screen
  // when it is, and the fee that is taken is the one that was shown. Only a
  // payment to an account can carry it (see handleSend).
  useEffect(() => {
    if (step !== 'confirm') return
    let active = true
    setVeilFee(undefined)
    const toAccount = (resolvedAddress ?? recipient).startsWith('G')
    const fee = toAccount ? fetchPlatformFee(selectedAsset?.issuer ? selectedAsset.code : 'XLM', Number(amount)) : Promise.resolve(null)
    void fee.then((asked) => { if (active) setVeilFee(asked) })
    return () => { active = false }
  // The payment cannot change while it is being confirmed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  useEffect(() => { hydrateCurrency() }, [])
  useEffect(() => {
    if (assets.length === 0) return
    void fetchPrices(assets).then(setPrices)
  }, [assets])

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
    if (memo.trim() && validateMemo(memo, memoType) !== null) return false
    return true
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
    beginTx()
    const link = takeLinkOut()
    const asked = connectTold ? null : connectPay
    /** Just before it is sent: from here on it is not offered again, from the link or by the app that asked. */
    const sending = (tx: { hash(): Buffer }) => {
      if (asked) markSent(asked, tx.hash().toString('hex'))
      link.spent()
    }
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
        const platformFee = veilFee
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
        sending(tx)
        const hash = await submitClassic(horizonServer, tx)
        setPaidFrom(feePayerKp.publicKey())
        setTxHash(hash)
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

        sending(assembled)
        const unconfirmed = () => new UnconfirmedTransactionError(UNCONFIRMED_MESSAGE, assembled.hash().toString('hex'), null)
        const sendResult = await rpcServer.sendTransaction(assembled).catch(() => { throw unconfirmed() })
        if (sendResult.status === 'ERROR') {
          throw new Error(`Transaction rejected: ${sendResult.errorResult?.toXDR('base64') ?? 'unknown'}`)
        }
        // Waits a little longer than the transaction is valid, so "not seen"
        // means it did not happen. A look that failed is not an answer: it is
        // asked again, and if the last one failed too, nothing is known.
        let looked = false
        for (let i = 0; i < TX_VALID_SECONDS + 15; i++) {
          const result = await rpcServer.getTransaction(sendResult.hash).catch(() => null)
          looked = result !== null
          if (result !== null && result.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
            if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
              throw new Error(`Transaction failed: ${result.status}`)
            }
            break
          }
          await new Promise(r => setTimeout(r, 1_000))
        }
        if (!looked) throw unconfirmed()
        setPaidFrom(feePayerKp.publicKey())
        setTxHash(sendResult.hash)
        // TODO(#1003): remove platform limitation call when multi-origin contract ships
        markFirstSpendCompleted(walletSession.getItem('invisible_wallet_address') || walletLocal.getItem('invisible_wallet_address'))
      }

      setStep('done')
    } catch (err: unknown) {
      // It may have gone through, so it is not offered again.
      if (err instanceof UnconfirmedTransactionError) {
        setTxHash(err.hash)
        setStep('unconfirmed')
        return
      }
      if (asked) writePending(asked)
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
      link.release()
    }
  }

  const amtNum = parseFloat(amount)
  const unitUsd = selectedAsset ? (prices[assetKey(selectedAsset)] ?? null) : null
  const worth =
    unitUsd != null && Number.isFinite(amtNum) && amtNum > 0
      ? `≈ ${formatFiat(amtNum * unitUsd, currencyCode, fxRate)}`
      : ''
  const feeXlm = formatTxAmount((Number(inclusionFee()) / 10_000_000).toFixed(7))

  const code = selectedAsset?.code ?? ''
  const held = selectedAsset ? parseFloat(selectedAsset.balance) : 0
  const most = selectedAsset ? maxSendable(selectedAsset) : 0
  const issuer = selectedAsset?.issuer ?? null
  const issuerName = issuer ? getRegisteredAsset(code, issuer)?.issuerName ?? null : null
  const canPickAsset = !assetLocked && assets.length > 1
  const destination = resolvedAddress ?? recipient
  /** Who is being paid, where there is more to call them than their address. */
  const payee = recipient.includes('*') ? recipient : contacts.find((c) => c.address === destination)?.name ?? null

  // A share of what can be sent, not of what is held: 75% of a balance that is
  // 70% reserve is a transaction the network refuses.
  function sendShare(part: number) {
    if (selectedAsset) setAmount((Math.floor(most * part * 1e7) / 1e7).toFixed(7).replace(/\.?0+$/, ''))
  }

  const paysIn = selectedAsset ? (
    <>
      <TokenIcon code={code} size={20} alt="" verified={getRegisteredAsset(code, issuer) !== null} /> {code}
    </>
  ) : (
    <Pending width="4em" label="Reading your balance" />
  )

  const askedFor = connectAppName && connectPay?.request.type === 'pay' && (
    <p className="veil-note">
      {connectAppName} asked for this payment (reference {connectPay.request.reference}). Check the address and the
      amount before you confirm.
    </p>
  )

  const form = (
    <form
      className="veil-form on-sand"
      data-long={amount.length > 10 || undefined}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (validateForm()) setStep('confirm')
      }}
    >
      <h2 className="sr-only">Your payment</h2>
      {askedFor}
      {requestError && (
        <p role="alert" className="veil-error">
          Payment request refused. {requestError}
        </p>
      )}

      {walletOffer && (
        <div className="veil-note grid justify-items-start gap-3">
          <p>
            You have {walletOffer.balance} {walletOffer.code} in your wallet address. Move it to your spending wallet to
            pay with it. You will be asked for your passkey.
          </p>
          {moveError && <p role="alert" className="veil-error">{moveError}</p>}
          <button
            type="button"
            className="veil-btn veil-btn--sm"
            onClick={() => void handleMoveFromWallet(walletOffer)}
            disabled={isMoving}
          >
            {isMoving ? 'Moving…' : `Move ${walletOffer.balance} ${walletOffer.code}`}
          </button>
        </div>
      )}

      <div>
        <div className="veil-form__line">
          <label htmlFor="send-amount">Amount</label>
          <div className="relative">
            {canPickAsset ? (
              <button
                ref={assetTriggerRef}
                type="button"
                className="veil-chip"
                onClick={() => setShowAssets((open) => !open)}
                aria-expanded={showAssets}
                aria-haspopup="listbox"
              >
                <span className="sr-only">Pay with</span>
                {paysIn}
                <ChevronDown size={16} aria-hidden="true" />
              </button>
            ) : (
              <span className="inline-flex min-h-10 items-center gap-2">{paysIn}</span>
            )}
            {showAssets && canPickAsset && (
              <AssetMenu
                label="Pay with"
                placement="popover"
                anchorRef={assetTriggerRef}
                options={assets.map((a) => ({ key: assetKey(a), code: a.code, issuer: a.issuer, balance: a.balance }))}
                selectedKey={selectedAsset ? assetKey(selectedAsset) : null}
                onSelect={(option) => {
                  const picked = assets.find((a) => assetKey(a) === option.key)
                  if (picked) setSelectedAsset(picked)
                }}
                onClose={() => setShowAssets(false)}
              />
            )}
          </div>
        </div>
        <div className="veil-form__amount">
          <input
            id="send-amount"
            className="veil-amount"
            type="number"
            inputMode="decimal"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            min="0"
            step="0.0000001"
            aria-label={`Amount in ${code || 'asset'}`}
          />
        </div>
        {unread && (
          <p role="status" className="veil-hint">
            {unread === 'old'
              ? 'Veil could not read your balances just now, so these are from the last time. '
              : 'Veil could not read your balances just now, so it cannot say what you can send. '}
            <button type="button" className="veil-link" onClick={() => setBalancesNonce((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        <div className="veil-form__under">
          {worth && <span>{worth}</span>}
          <span>
            {/* "Balance" would be a different figure for XLM, part of which is locked. */}
            {unread === 'none' ? null : selectedAsset ? `${formatTokenAmount(most.toFixed(7))} ${code} available` : <Pending width="9em" />}
          </span>
        </div>
        <div className="veil-form__picks">
          {[0.25, 0.5, 0.75, 1].map((part) => (
            <button key={part} type="button" className="veil-chip" onClick={() => sendShare(part)}>
              {part === 1 ? 'Max' : `${part * 100}%`}
            </button>
          ))}
        </div>
        {most > 0 && amtNum > most && (
          <p role="alert" className="veil-error mt-3">
            That is more than you can send.
          </p>
        )}
        {held - most > 0.00001 && (
          <p className="veil-hint">
            {formatTxAmount((held - most).toFixed(2))} {code} stays behind for the network&apos;s reserve and fee.
          </p>
        )}
      </div>

      <div>
        <label htmlFor="send-recipient" className="veil-label">
          To
        </label>
        <input
          id="send-recipient"
          className="input-field mono"
          type="text"
          placeholder="G…, C… or name*domain"
          value={recipient}
          onChange={(e) => {
            setRecipient(e.target.value.trim())
            setImgError(null)
            setRequestError(null)
          }}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="veil-chip" onClick={() => setShowPicker(true)}>
            Contacts
          </button>
          {hasCamera && (
            <button type="button" className="veil-chip" onClick={() => setShowScanner(true)}>
              Scan a code
            </button>
          )}
          <button type="button" className="veil-chip" onClick={() => fileInputRef.current?.click()} disabled={imgDecoding}>
            {imgDecoding ? 'Reading it…' : 'Code from a photo'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleImageFile(file)
            }}
          />
        </div>
        <div aria-live="polite">
          {isResolvingName && <p className="veil-hint">Looking up {recipient}…</p>}
          {!recipient.includes('*') && payee && <p className="veil-hint">{payee}, from your contacts.</p>}
          {resolvedAddress && (
            <p className="veil-hint">
              {recipient} is <span className="veil-mono text-fg">{shortAddress(resolvedAddress)}</span>
            </p>
          )}
          {nameResolutionError && <p className="veil-error mt-2">{nameResolutionError}</p>}
          {imgError && <p className="veil-error mt-2">{imgError}</p>}
        </div>
      </div>

      <div>
        <label htmlFor="send-memo" className="veil-label">
          Memo (optional)
        </label>
        <input
          id="send-memo"
          className="input-field"
          type="text"
          placeholder="A note, or an exchange’s code"
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          // A reference another app put here is how it finds the payment.
          // Editing it would send money the app could not match.
          readOnly={connectMemoLocked}
          aria-invalid={memoFieldError ? true : undefined}
          aria-describedby={memoFieldError ? 'send-memo-error' : undefined}
        />
        {memoFieldError && (
          <p id="send-memo-error" role="alert" className="veil-error mt-2">
            {memoFieldError}
          </p>
        )}
      </div>

      <dl className="veil-rows">
        <div>
          <dt>You keep</dt>
          <dd>
            {selectedAsset ? `${formatTokenAmount(Math.max(0, held - (amtNum > 0 ? amtNum : 0)))} ${code}` : <Pending />}
          </dd>
        </div>
        {issuer && (
          <div>
            <dt>Issued by</dt>
            <dd>{issuerName ?? <span className="veil-mono">{shortAddress(issuer)}</span>}</dd>
          </div>
        )}
        <div>
          <dt>Network fee</dt>
          <dd>{feeXlm} XLM</dd>
        </div>
      </dl>

      <div className="veil-form__go">
        {assetLocked && requestedAsset && (
          <p className="veil-hint">
            This cash-out is priced in {requestedAsset.code} and can only be paid in {requestedAsset.code}.
          </p>
        )}
        <button type="submit" className="btn-gold" disabled={!validateForm()}>
          Review &amp; sign with passkey
        </button>
      </div>
    </form>
  )

  const check = (
    <Stage
      is="check"
      title="Check it, then sign"
      amount={formatTxAmount(amount)}
      unit={code}
      go={
        <>
          <button type="button" className="btn-gold" onClick={handleSend} disabled={veilFee === undefined}>
            Confirm &amp; sign
          </button>
          <button type="button" className="btn-ghost" onClick={() => setStep('form')}>
            Edit
          </button>
        </>
      }
    >
      {askedFor}
      <dl className="veil-rows">
        <div>
          <dt>To</dt>
          <dd>
            {payee && <p className="mb-1">{payee}</p>}
            <WholeAddress value={destination} />
          </dd>
        </div>
        {issuer && (
          <div>
            <dt>Issued by</dt>
            <dd>{issuerName ? `${issuerName}, ${shortAddress(issuer)}` : <WholeAddress value={issuer} />}</dd>
          </div>
        )}
        {memo && (
          <div>
            <dt>Memo</dt>
            <dd>{memoType ? `${memo} (${memoType})` : memo}</dd>
          </div>
        )}
        <div>
          <dt>Network</dt>
          <dd>{network.displayName}</dd>
        </div>
        <div>
          <dt>Network fee</dt>
          <dd>{feeXlm} XLM</dd>
        </div>
        {veilFee !== null && (
          <div>
            <dt>Veil&apos;s fee</dt>
            <dd>{veilFee ? `${formatTxAmount(veilFee.amount)} ${veilFee.assetCode}` : <Pending />}</dd>
          </div>
        )}
      </dl>
      {/* TODO(#1003): remove platform limitation warning when multi-origin contract ships */}
      {isFirstSpendNotice && (
        <p id="first-spend-limitation-notice" role="note" className="veil-note">
          {FIRST_SPEND_LIMITATION_MESSAGE}
        </p>
      )}
    </Stage>
  )

  const wait = (
    <Stage is="wait" title="Waiting for your passkey" amount={formatTxAmount(amount)} unit={code}>
      <p className="veil-text">Approve it, and Veil sends the payment.</p>
    </Stage>
  )

  const done = (
    <Stage
      is="done"
      title="Sent"
      amount={formatTxAmount(amount)}
      unit={code}
      go={
        connectAppName ? (
          <button
            type="button"
            className="btn-gold"
            onClick={() => { try { window.close() } catch { /* stays open */ } router.push('/dashboard') }}
          >
            Back to {connectAppName}
          </button>
        ) : (
          <button type="button" className="btn-gold" onClick={() => router.push('/dashboard')}>
            Done
          </button>
        )
      }
    >
      <p className="veil-text">To {payee ?? <span className="veil-mono">{shortAddress(destination)}</span>}</p>
      {txHash && <p><TxLink hash={txHash} /></p>}
    </Stage>
  )

  const unconfirmed = (
    <Stage
      is="check"
      title="Sent, not confirmed yet"
      amount={formatTxAmount(amount)}
      unit={code}
      go={
        <button
          type="button"
          className="btn-gold"
          onClick={() => {
            if (connectPay && !connectTold) {
              // The app is told what it is told when the window is closed.
              answer(connectPay, { ok: false, error: 'cancelled' })
              clearPending()
              setConnectTold(true)
              try { window.close() } catch { /* stays open */ }
            }
            router.push('/dashboard')
          }}
        >
          {connectAppName ? `Back to ${connectAppName}` : 'Done'}
        </button>
      }
    >
      <p className="veil-text">To {payee ?? <span className="veil-mono">{shortAddress(destination)}</span>}</p>
      <p role="status" className="veil-text">{UNCONFIRMED_MESSAGE}</p>
      {txHash && <p><TxLink hash={txHash} /></p>}
    </Stage>
  )

  const failed = (
    <Stage
      is="failed"
      title="The payment failed"
      go={
        <button type="button" className="btn-gold" onClick={() => setStep('form')}>
          Try again
        </button>
      }
    >
      <p className="veil-text">{errorMsg}</p>
    </Stage>
  )

  const beside = step === 'form' && (recentRecipients.length > 0 || isPrivacyEnabled()) && (
    <>
      {recentRecipients.length > 0 && (
        <section aria-labelledby="send-recent" className="max-w-[460px]">
          <h2 id="send-recent" className="veil-h3">
            People you have paid
          </h2>
          <ul className="veil-list mt-2 list-none">
            {recentRecipients.map((address) => {
              const name = contacts.find((c) => c.address === address)?.name
              return (
                <li key={address}>
                  <button type="button" className="veil-row cursor-pointer" onClick={() => setRecipient(address)}>
                    {name && <span className="font-semibold">{name}</span>}
                    <span className={`veil-mono ${name ? 'text-muted' : ''}`}>{shortAddress(address)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {/* Entry to the #716 private-send flow. Flag-gated and testnet-only like
          every privacy surface; the screen it opens states plainly what a
          private send does and does not promise. */}
      {isPrivacyEnabled() && (
        <p className="veil-text">
          There is also a{' '}
          <Link className="veil-inline text-fg" href={`/privacy/send${recipient ? `?to=${encodeURIComponent(recipient)}` : ''}`}>
            preview of private payments
          </Link>
          , on testnet.
        </p>
      )}
    </>
  )

  return (
    <>
      <Job
        step={step}
        title={<Shout lines={['Send', 'money *']} thing="card" />}
        lead="To any Stellar address. It arrives in seconds, and it can’t be undone."
        side={beside}
      >
        {{ form, confirm: check, signing: wait, done, unconfirmed, error: failed }[step]}
      </Job>

      {showPicker && (
        <ContactPicker
          onSelect={(contact) => { setRecipient(contact.address); setShowPicker(false) }}
          onClose={() => setShowPicker(false)}
        />
      )}

      {showScanner && (
        <QrScanner
          onScan={(value) => {
            // Close on refusal too: the reason is shown on the form, and a
            // scanner left open would keep re-reading the same bad code.
            applyPaymentRequest(value)
            setShowScanner(false)
          }}
          onClose={() => setShowScanner(false)}
        />
      )}
    </>
  )
}
