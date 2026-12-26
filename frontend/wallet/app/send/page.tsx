'use client'

import { openActivityFeed, useActivityFeed } from '@/lib/activityFeed'
import { recentlyPaid } from '@/lib/recentlyPaid'
import { freeForCall, inclusionFee } from '@/lib/fees'
import { maxSendable as libMaxSendable } from '@/lib/sendable'
import { Pending, TokenIcon } from '@/components/ui/primitives'
import { Job, Stage, TxLink, WholeAddress } from '@/components/ui/Job'
import { Shout } from '@/components/defi/Shout'
import { AssetMenu } from '@/components/AssetMenu'
import { useContacts } from '@/components/useContacts'
import { HeldInWallet } from '@/components/HeldInWallet'
import { useAlreadyPaid, useDepositsPaid } from '@/hooks/useDepositsPaid'
import { useAccountToPay } from '@/hooks/useAccountToPay'
import { useDepositPayee } from '@/hooks/useDepositPayee'
import { useSessionWallet } from '@/hooks/useSessionWallet'
import { AccountNote, AskedRows, Careful, DepositElsewhere, DepositTo, JustPaid, NumberedTo, OnItsWay, PayeeNote, PaysYourself, WhoseAccount, WhoseWallet } from '@/components/deposit/SendTo'
import { figure } from '@/components/deposit/words'
import { ArrowUpRight, ChevronDown } from 'lucide-react'
import { useState, useEffect, useMemo, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { resolveFederation } from '@/lib/federation'

import {
  Keypair, TransactionBuilder, BASE_FEE, Asset, Operation, Memo,
  Contract, rpc as SorobanRpc, nativeToScVal, Horizon, StrKey,
} from '@stellar/stellar-sdk'
import { fetchPlatformFee, type PlatformFee } from '@/lib/platformFee'
import { shortAddress } from '@/lib/about'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { walletLocal, walletSession } from '@/lib/walletStorage'
const Server = Horizon.Server
import { ContactPicker } from '@/components/ContactPicker'
import { QrScanner } from '@/components/QrScanner'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { ONE_IN_DOUBT, inDoubt, rememberPaid, settlePaid } from '@/lib/depositsPaid'
import { noteCashOutPaid } from '@/lib/nairaOrders'
import { forOtherNetwork, readPaymentRequest, resolveRequestedAsset } from '@/lib/requestedAsset'
// #704: SEP-7 URIs may declare the memo kind; it is parsed alongside the
// memo so the submit path builds the right Stellar Memo instead of assuming
// text.
import { buildStellarMemo, validateMemo } from '@/lib/sep7'
import { getRegisteredAsset } from '@/lib/assets'
import { buildSep7Memo, type Sep7MemoType } from '@/lib/sep7'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { PASSKEY_NO_CREDENTIAL_MESSAGE, PasskeyCeremonyError, isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { forgetMoved, homeOf } from '@/lib/homeSnapshot'
import { horizonErrorMessage, loadPayingAccount } from '@/lib/horizonError'
import { filterPlainAssetBalances, type HorizonBalanceEntry } from '@/lib/lpPositions'
import { spendableNativeXlm } from '@/lib/reserves'
import { CONTRACT_MEMO_MESSAGE, validateMemoText } from '@/lib/memo'

import { getNativeAssetContractId, getNetwork, getNetworkName, getUsdcIssuer } from '@/lib/network'
import { depositsAreOpen, readAmount, type DepositAsset, type Refused } from '@/lib/depositAddresses'
import { DEPOSITS_CLOSED, asDepositAsset, behindAddress, issuerOf, payPath, readDeposit, readDepositAddress, readDepositLink, readHandOver, toPay, type DepositRequest } from '@/lib/depositToPay'
import { DEPOSIT_NETWORKS, tooMuchAtOnce } from '@/lib/depositNetworks'
import { payDepositAddress } from '@/lib/muxedPayment'
import { cannotTake, paySpendingAddress, veilFeeOperation, type PaidAsset } from '@/lib/spendingPayment'
import { formatUnits } from '@/lib/yield/units'
import { beginTx, endTx } from '@/lib/txState'
import { takeLinkOut } from '@/lib/linkInAddress'
import { assembleCall, signCall } from '@veil/testnet-fees'
import { submitClassic } from '@/lib/submitClassic'
import { notSent } from '@/lib/txFailed'
import { sendAndWait } from '@/lib/walletInvoke'
import { LOOK_LIMIT_MS, UnconfirmedTransactionError, withTimeLimit } from '@/lib/txUnconfirmed'
import { TX_VALID_SECONDS, applyTxDeadline } from '@/lib/txValidity'
import { fetchPrices } from '@/lib/fetchPrice'
import { formatFiat, hydrateCurrency, useCurrency } from '@/lib/currency'
import { isPrivacyEnabled } from '@/lib/privacy/config'
import { getConnectApp, paymentMemo, type PendingConnect } from '@/lib/connect'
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
/** What paying a deposit address takes on this network. */
const onDeposits = () => DEPOSIT_NETWORKS[getNetworkName()]

/** XLM as a request asks for it. It has no issuer. */
const XLM_ASKED: PaidAsset = { code: 'XLM', issuer: null }

/** The asset's contract, which pays an address that starts with C. */
const contractOf = ({ code, issuer }: PaidAsset): string =>
  issuer ? new Asset(code, issuer).contractId(network.networkPassphrase) : getNativeAssetContractId()

type Step = 'form' | 'confirm' | 'signing' | 'done' | 'unconfirmed' | 'error'

interface WalletAsset {
  code: string
  issuer: string | null
  contractId: string | null
  /** Decimal string from Horizon. '0' when the account could not be loaded. */
  balance: string
  /**
   * What the network will actually let go of: the balance less the reserve it
   * locks, which only XLM has, and less what open offers hold. Held
   * separately from `balance` because both are true and the screen needs each —
   * the balance is what the account holds, this is what it can send.
   */
  spendable?: string
}

/** How long to wait before the balances are read again by themselves, after one failed read and after two. */
const READ_AGAIN_MS = [3_000, 8_000]

/** An issued asset's balance without what its owner's open offers would sell. */
const withoutOffers = (selling: string | undefined, balance: string) =>
  Number(selling ?? 0) > 0 ? Math.max(0, Number(balance) - Number(selling)).toFixed(7) : balance

function assetKey(a: WalletAsset): string {
  return a.issuer ? `${a.code}:${a.issuer}` : a.code
}

/** An amount as it is typed (".5", "5."), in smallest units and exactly. Null when it is not one that can be paid. */
const unitsOf = (typed: string) => readAmount(typed.trim().replace(/^\./, '0.').replace(/\.$/, ''))

/**
 * What is typed as an amount, with a comma for the decimals as many people write
 * them. "1,000" pasted in one piece can be a thousand or one, so it stays as it
 * is, and the form asks for it in numbers. Nothing else is changed or left out.
 */
const typedAmount = (text: string) => {
  const typed = text.trim()
  return /^\d*,\d*$/.test(typed) && !/,\d{3}$/.test(typed) ? typed.replace(',', '.') : typed
}

/** A payment to an address with a number in it (W… or M…), as it was put before the person. This, and not the form, is what is signed. */
interface Reviewed {
  asset: PaidAsset
  /** In smallest units (7 decimals). */
  amount: bigint
  to: DepositRequest
  asked: DepositRequest | null
}

/** The page's assets carry the reserve-adjusted figure; the arithmetic lives in lib. */
function maxSendable(asset: WalletAsset, setAside: number): number {
  return Math.max(0, libMaxSendable(asset, inclusionFee()) - (asset.issuer ? 0 : setAside))
}

/** For the scanner: also one that is refused, so that the form can say why. */
const depositScan = { is: (value: string) => readDeposit(value) !== null, name: 'an address with a number in it (M... or W...), its pay link' }

/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(
  SendPage,
  // On a slow phone this is what somebody looks at for some seconds after "Pay with Veil".
  <Job title={<Shout lines={['Send', 'money *']} thing="card" />} step="opening">
    <Stage is="wait" title="Opening Send">
      <p className="veil-text">One moment, please.</p>
    </Stage>
  </Job>,
)

function SendPage() {
  const router = useRouter()
  useInactivityLock()
  const [step, setStep]               = useState<Step>('form')
  const [recipient, setRecipient]     = useState('')
  const [resolvedAddress, setResolvedAddress] = useState<string | null>(null)
  /** What was in the address field when it was pasted there or left. What is still being typed is not told that it is wrong. */
  const [leftAs, setLeftAs] = useState<string | null>(null)
  const pasting = useRef(false)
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
    // Not the address of the name that was here before, while this one is looked up.
    setResolvedAddress(null)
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
   * the list arrives. XLM is one of them, without an issuer: the list does not
   * begin with it. `null` means the request named none.
   */
  const [requestedAsset, setRequestedAsset] = useState<PaidAsset | null>(null)
  /**
   * True when the screen that handed off this payment can only be paid in the
   * asset it named. Cash out sets it: the order is priced in USDC, and the same
   * number sent in XLM is a different amount of money. On 2026-11-15 a user
   * without enough USDC switched the picker to XLM and paid a USDC order with
   * the same figure in XLM, twice.
   */
  const [assetLocked, setAssetLocked]       = useState(false)
  /** The last pay link of a deposit address that was filled in. It counts while its address is the one to pay. */
  const [depositAsked, setDepositAsked]     = useState<DepositRequest | null>(null)
  /** The asset it asks for, until the person picks one themselves. Nothing can be paid while another one is chosen. */
  const [depositIn, setDepositIn]           = useState<DepositAsset | null>(null)
  /** A pay link for the other network than the wallet is on. */
  const [elsewhere, setElsewhere]           = useState<DepositRequest | null>(null)
  const [linkError, setLinkError]           = useState<string | null>(null)
  const [reviewed, setReviewed]             = useState<Reviewed | null>(null)
  /** Why the last payment request was refused, in words (#791). */
  const [requestError, setRequestError]     = useState<string | null>(null)
  const formHeading = useRef<HTMLHeadingElement>(null)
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
  /** The address that the memo above came with, in one request. That request has to be read again by a person, and not just a memo that was typed for somebody else. */
  const memoCameWith = useRef<string | null>(null)
  /** A memo that was here was taken out, because the address says by itself who paid. */
  const [memoGone, setMemoGone]       = useState(false)
  const memoIsText = !memoType || String(memoType).toUpperCase().replace(/^MEMO_/, '') === 'TEXT'
  const memoLengthError = memoIsText ? validateMemoText(memo) : null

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
    const to = q.get('to')
    // To a deposit address: all of it is read at once, or none of it is used.
    const handedOver = readHandOver(q)
    if (handedOver) {
      if (fillInDeposit(handedOver, setRequestError)) formHeading.current?.focus({ preventScroll: true })
      memoCameWith.current = to
      setMemo(q.get('memo') ?? '')
      return
    }
    const other = forOtherNetwork(q.get('network'), getNetworkName())
    if (other) { setRequestError(other); return }
    const code = q.get('asset') ?? undefined
    const issuer = q.get('issuer') ?? undefined
    if (code || issuer) {
      const resolved = resolveRequestedAsset(code, issuer, getNetworkName())
      if (!resolved.ok) { setRequestError(resolved.reason); return }
      setRequestedAsset(resolved.asset ?? XLM_ASKED)
      if (q.get('lock') === 'asset') setAssetLocked(true)
    }
    const amt = q.get('amount')
    const m = q.get('memo')
    const rawMt = (q.get('memo_type') ?? '').toLowerCase().trim()
    const normalizedMt = rawMt.startsWith('memo_') ? rawMt.slice(5) : rawMt
    const mt = ['text', 'id', 'hash', 'return'].includes(normalizedMt)
      ? normalizedMt
      : null
    if (to) {
      setRecipient(to)
      // They came from another page, and the menu stands between them and the payment.
      formHeading.current?.focus({ preventScroll: true })
    }
    if (amt) setAmount(amt)
    if (m) {
      memoCameWith.current = to
      setMemo(m)
    }
    if (m && mt) setMemoType(mt)
  // eslint-disable-next-line react-hooks/exhaustive-deps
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
  /** Whether what the form has now is the payment that the app asked for. */
  function isWhatWasAsked(asked: Extract<PendingConnect['request'], { type: 'pay' }>): boolean {
    const askedMemo = paymentMemo(asked)
    return (resolvedAddress ?? recipient).trim() === asked.to
      && Number(amount) === Number(asked.amount)
      && selectedAsset?.code === asked.asset
      && selectedAsset.issuer === (asked.asset === 'XLM' ? null : getUsdcIssuer())
      // The reference is how the app's server knows whose payment this is.
      && (askedMemo === null || (memo.trim() === askedMemo && memoIsText))
  }
  const connectMemoLocked =
    connectPay?.request.type === 'pay' && paymentMemo(connectPay.request) !== null
  const connectAppName = connectPay ? getConnectApp(connectPay.appId, ALLOW_DEMO_APP)?.name ?? null : null
  // Tell the app as soon as the payment is through, so closing this window
  // early does not leave it waiting.
  useEffect(() => {
    if (step !== 'done' || !txHash || !paidFrom || !connectPay || connectPay.request.type !== 'pay' || connectTold) return
    // The fields can be edited after the hand-off. If what was sent is not
    // what the app asked for, say so instead of passing it off as its payment.
    const asked = connectPay.request
    const askedMemo = paymentMemo(asked)
    answer(connectPay, isWhatWasAsked(asked)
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
  const myWallet = useSessionWallet()
  const [walletHeld, setWalletHeld]   = useState<IssuedWalletAsset[]>([])
  const [isMoving, setIsMoving]       = useState(false)
  const [moveError, setMoveError]     = useState<string | null>(null)
  /** Bumped after a move, or a failed read, so the balances below are read again. */
  const [balancesNonce, setBalancesNonce] = useState(0)
  /** The balances could not be read. What is shown is then what Home last read, or nothing. */
  const [unread, setUnread]           = useState<'old' | 'none' | null>(null)
  /** The account that pays, as it was last read. */
  const payer = useRef<Horizon.AccountResponse | null>(null)
  /** The spending account of this browser, which pays. */
  const [mySpending, setMySpending]   = useState<string | null>(null)

  useEffect(() => {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) return
    let active = true
    const wanted = requestedAsset?.issuer ? [{ code: requestedAsset.code, issuer: requestedAsset.issuer, balance: '0' }] : []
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
    setMySpending(signerPublicKey)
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
    // A read that never ends is a failed one: the form then says so, and offers another.
    withTimeLimit(server.loadAccount(signerPublicKey), LOOK_LIMIT_MS).then(account => {
      if (!current) return
      payer.current = account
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
        const issued = b as { asset_code: string; asset_issuer: string; balance: string; selling_liabilities?: string }
        const asset  = new Asset(issued.asset_code, issued.asset_issuer)
        return {
          code: issued.asset_code,
          issuer: issued.asset_issuer,
          contractId: asset.contractId(network.networkPassphrase),
          balance: issued.balance,
          // What an open offer holds cannot be sent.
          spendable: withoutOffers(issued.selling_liabilities, issued.balance),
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

  const destination = resolvedAddress ?? recipient
  /** The address with a number in it (W… or M…) that is to be paid, why it cannot be, or null for any other address. */
  const deposit = useMemo(() => readDepositAddress(destination), [destination])
  const depositRequest = depositAsked?.address === destination ? depositAsked : null
  /** What this browser sent to it a moment ago, and what had come in for the link before. */
  const paidAddress = deposit ? (deposit.ok ? deposit.address : null) : destination.length === 56 ? destination : null
  const paidBefore = useDepositsPaid(step !== 'signing' ? paidAddress : null, getNetworkName())
  const doubt = paidBefore.find(({ is }) => is === 'sent') ?? null
  /** One that went through, where money is real: perhaps in another tab, while this one stood open. */
  const justPaid = (onDeposits().realMoney && paidBefore.find(({ is }) => is === 'landed')) || null
  const already = useAlreadyPaid(depositRequest)
  /** Whom it pays: a wallet's contract (W…), or an ordinary account (M…), which is paid just as a G… address is. */
  const paysTo = useMemo(() => (deposit?.ok ? behindAddress(deposit.address) : null), [deposit])
  const wallet = paysTo?.kind === 'contract' ? paysTo.is : null
  const account = paysTo?.kind === 'account' ? paysTo.is : null
  /** Whether the wallet or the account behind it is on Stellar, before any of it can be signed. */
  const paidWallet = useDepositPayee(getNetworkName(), wallet)
  const paidAccount = useAccountToPay(getNetworkName(), account)
  /** Set aside while a contract is paid. Nothing is while the address is not known. */
  const setAside = wallet ? onDeposits().room : destination.startsWith('C') ? freeForCall() : 0
  /** Whether it is one of Veil's deposit addresses, with what holds for those: every W… is, and an M… when it came in a pay link. */
  const asDeposit = wallet !== null || (account !== null && depositRequest !== null)
  /** An address on the very account that pays: it is a real payment, and the balance stays the same. */
  const ownAccount = account !== null && account === mySpending
  /** Why the account cannot take this, in words. Null as well while it is not known. */
  const accountWhy = paidAccount.is && paidAccount.is !== 'reading' && selectedAsset
    ? cannotTake(getNetworkName(), paidAccount.is, selectedAsset, unitsOf(amount))
    : null
  const sendingNow = useRef(false)

  // A memo that was typed for another address goes. One that came with this very address is left for the person to look at.
  useEffect(() => {
    if (account && memo && !connectMemoLocked && memoCameWith.current !== destination) {
      setMemo('')
      setMemoType(undefined)
      setMemoGone(true)
    }
    if (!account) setMemoGone(false)
  }, [account, memo, connectMemoLocked, destination])

  // Some of it came in already: the rest is filled in, unless another amount was typed.
  useEffect(() => {
    if (!depositAsked || !already || already === 'unknown' || already.state !== 'part') return
    const rest = depositAsked.amount! - already.totals[depositAsked.asset!]!
    const before = formatUnits(toPay(depositAsked)!)
    if (rest === depositAsked.rest) return
    setDepositAsked({ ...depositAsked, rest })
    setAmount((typed) => (typed === before ? formatUnits(rest) : typed))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [already])

  // One that was in doubt and went through is written to its cash-out as well.
  useEffect(() => {
    const landed = paidBefore.find(({ is }) => is === 'landed')
    if (landed) noteCashOutPaid(landed.address, landed.hash)
  }, [paidBefore])

  // The one that was in doubt is found, or can no longer go through.
  useEffect(() => {
    if (step !== 'unconfirmed' || !txHash) return
    const it = paidBefore.find(({ hash }) => hash === txHash)
    if (it?.is === 'landed') setStep('done')
    if (it?.is === 'gone') {
      setErrorMsg(`${onDeposits().name} did not take this payment, and it can no longer go through. Nothing was paid.`)
      setStep('error')
    }
  }, [step, txHash, paidBefore])

  /** What the spending account lacks for the fee, where that is said before the passkey: the XLM it has free, or null when it has enough. */
  const freeXlm = Number(assets.find((a) => a.code === 'XLM' && !a.issuer)?.spendable ?? 0)
  const depositLacks = wallet && onDeposits().realMoney && unread === null && assets.length > 0 && freeXlm < onDeposits().room ? { free: freeXlm } : null
  /** The same for an account (M…), which is paid for the network's bid alone. XLM is sent without it (lib/sendable.ts), so this is for any other asset. What is free is worked out with a rounding of one unit. */
  const feeLacks = account && selectedAsset?.issuer && unread === null && assets.length > 0 && Math.round(freeXlm * 10_000_000) + 1 < Number(inclusionFee())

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
    // None on a payment to oneself: nothing is paid to anybody.
    const toAccount = /^[GM]/.test(resolvedAddress ?? recipient) && !ownAccount
    const fee = toAccount ? fetchPlatformFee(selectedAsset?.issuer ? selectedAsset.code : 'XLM', Number(amount)) : Promise.resolve(null)
    void fee.then((asked) => {
      if (!active) return
      // It is asked for by the asset's code. Another asset of that name is not what it is taken in.
      const same = asked !== null && asked.assetIssuer === (selectedAsset?.issuer ?? null)
      // And only when the account covers it too: the check shows what is signed.
      const covered = same && (!payer.current || veilFeeOperation(payer.current, formatUnits(unitsOf(amount) ?? 0n), asked, inclusionFee()) !== null)
      setVeilFee(covered ? asked : null)
    })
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
      contractId: contractOf(requestedAsset),
      balance: '0',
    }
    setAssets(prev => [...prev, unheld])
  }, [assets, requestedAsset])

  // The same for the asset a pay link asks for, which can be XLM. A list that is read again keeps to it.
  useEffect(() => {
    if (!depositIn || assets.length === 0) return
    const issuer = issuerOf(depositIn)
    const match = assets.find((a) => a.code === depositIn && a.issuer === issuer)
    if (match) { setSelectedAsset(match); return }
    setAssets((prev) => [...prev, {
      code: depositIn,
      issuer,
      contractId: new Asset(depositIn, issuer!).contractId(network.networkPassphrase),
      balance: '0',
    }])
  }, [assets, depositIn])

  /** The link that was filled in is not what is paid now: its amount goes with it, and one that was typed stays. */
  function leaveLink() {
    const asks = depositAsked && toPay(depositAsked)
    if (asks !== null) setAmount((typed) => (typed === formatUnits(asks) ? '' : typed))
    setDepositAsked(null)
    if (!assetLocked) setDepositIn(null)
  }

  /** Another recipient, from a list or typed. */
  function payTo(address: string) {
    if (address !== recipient) leaveLink()
    setRecipient(address)
    setRequestError(null)
    setLinkError(null)
    setElsewhere(null)
  }

  /**
   * Fill in a deposit address, with what its link asks for. One that is refused,
   * or for the other network, fills in nothing. True when it was filled in.
   */
  function fillInDeposit(read: DepositRequest | Refused, refusedBecause: (reason: string) => void): boolean {
    setElsewhere(null)
    setLinkError(null)
    setRequestError(null)
    if (!read.ok) { leaveLink(); refusedBecause(read.reason); return false }
    if (read.network !== getNetworkName()) { leaveLink(); setElsewhere(read); return false }
    const asks = toPay(read)
    const before = depositAsked && toPay(depositAsked)
    setRecipient(read.address)
    // An amount that was typed stays when the link asks for none. One that an earlier link asked for does not.
    setAmount((typed) => (asks !== null ? formatUnits(asks) : before && typed === formatUnits(before) ? '' : typed))
    setDepositAsked(read)
    // A cash-out keeps to its own asset, whatever is asked for here.
    if (!assetLocked) {
      setRequestedAsset(null)
      setDepositIn(read.asset)
    }
    if (read.locked) {
      setAssetLocked(true)
      setRequestedAsset({ code: read.asset!, issuer: issuerOf(read.asset!) })
    }
    return true
  }

  /**
   * Apply a scanned or uploaded QR value: a bare address, or a SEP-7 request
   * whose asset must resolve to an exact `code:issuer`. A refused request fills
   * in nothing — not even the address — and says why.
   */
  function applyPaymentRequest(value: string): boolean {
    const toDeposit = readDeposit(value)
    if (toDeposit) return fillInDeposit(toDeposit, setRequestError)
    setElsewhere(null)
    setLinkError(null)
    const read = readPaymentRequest(value, getNetworkName(), assets)
    if (!read.ok) {
      setRequestError(read.reason)
      return false
    }
    setRequestError(null)
    const { prefill } = read
    leaveLink()
    setRecipient(prefill.destination)
    if (prefill.amount) setAmount(prefill.amount)
    if (prefill.memo) {
      memoCameWith.current = prefill.destination
      setMemo(prefill.memo)
      setMemoType(prefill.memoType)
    }
    if (read.asset) {
      setRequestedAsset(read.asset)
    } else if (value.trim().toLowerCase().startsWith('web+stellar:')) {
      // A SEP-7 request that names no asset is asking for native XLM.
      setRequestedAsset(XLM_ASKED)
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

  function memoProblem(): string | null {
    if (!memo.trim()) return null
    const to = resolvedAddress ?? recipient
    const numbered = /^[WM]/.exec(to)?.[0]
    if (numbered && connectMemoLocked) {
      return `${connectAppName ?? 'The app'} asked for another payment, and finds it by this memo. ${numbered === 'W' ? 'A deposit address (W…)' : 'An address that starts with M'} cannot carry one. Pay the address that was asked for, or open Send by itself to pay this one.`
    }
    if (numbered === 'M') return 'An address that starts with M has a number in it that says who paid, so it takes no memo. Take the memo out to pay it. If you were told to use this memo, ask for the address again.'
    if (numbered) return 'A payment to a deposit address (W…) cannot carry a memo. The address itself says who paid. Take the memo out to pay it.'
    return to.startsWith('C') ? CONTRACT_MEMO_MESSAGE : validateMemo(memo, memoType)
  }

  /** What the form pays an address with a number in it, or null while it cannot. The asset and the amount are exact, and nothing is made up for one that is missing. */
  function depositToReview(): Reviewed | null {
    const units = unitsOf(amount)
    if (!deposit?.ok || !paysTo || !selectedAsset || units === null) return null
    // Paid again now, it could be paid twice.
    if (doubt) return null
    const known = asDepositAsset(selectedAsset)
    if (depositIn && depositIn !== known) return null
    // Veil's own deposit addresses: every W…, and an M… that came in a pay link.
    if (asDeposit && (!known || !depositsAreOpen() || tooMuchAtOnce(getNetworkName(), known, units))) return null
    if (wallet && (paidWallet.is !== 'ready' || depositLacks)) return null
    if (account && (paidAccount.is === 'reading' || accountWhy || feeLacks)) return null
    // What was read last time may be old. The network then says whether there is enough.
    if (unread === null && Number(amount) > maxSendable(selectedAsset, setAside)) return null
    return { to: deposit, asked: depositRequest, asset: { code: selectedAsset.code, issuer: selectedAsset.issuer }, amount: units }
  }

  function validateForm(): boolean {
    if (deposit) return depositToReview() !== null && !lockedAssetMismatch() && memoProblem() === null
    const isFederated = recipient.trim().includes('*')
    const validAddress = isFederated
      ? Boolean(resolvedAddress)
      : (recipient.startsWith('G') || recipient.startsWith('C')) && recipient.length === 56
    if (!validAddress) return false
    if (unitsOf(amount) === null) return false
    if (!selectedAsset) return false
    if (lockedAssetMismatch()) return false
    if (memoProblem() !== null) return false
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
    // Two presses can come before the first is drawn.
    if (sendingNow.current) return
    sendingNow.current = true
    beginTx()
    const link = takeLinkOut()
    const asked = connectTold ? null : connectPay
    /** Just before it is sent: from here on it is not offered again, from the link or by the app that asked. */
    const sending = (hash: string) => {
      if (asked) markSent(asked, hash)
      link.spent()
      setTxHash(hash)
    }
    /** The same for an address without a number: this browser keeps it until it is known what became of it. */
    let kept: string | null = null
    const keeping = (hash: string, tx: { timeBounds?: { maxTime: string } | null }) => {
      sending(hash)
      rememberPaid({ network: network.name, address: destination, asset: selectedAsset?.code ?? 'XLM', amount: unitsOf(amount)!, hash, until: Number(tx.timeBounds?.maxTime) || Math.floor(Date.now() / 1000) + TX_VALID_SECONDS })
      kept = hash
    }
    setTxHash(null)
    setStep('signing')
    setErrorMsg(null)
    try {
      if (lockedAssetMismatch()) {
        setErrorMsg(`This payment can only be made in ${requestedAsset?.code ?? 'the requested asset'}.`)
        setStep('error')
        return
      }
      const memoErr = memoProblem()
      if (memoErr) {
        setErrorMsg(memoErr)
        setStep('error')
        return
      }

      const signerSecret = walletSession.getItem('veil_signer_secret')
        || walletLocal.getItem('veil_signer_secret')
      if (!signerSecret) {
        setErrorMsg(`Your spending account is not open in this browser. ${reviewed ? 'Nothing was paid. ' : ''}Go to Home and tap “Set up fee-payer”.`)
        setStep('error')
        return
      }
      const feePayerKp = Keypair.fromSecret(signerSecret)
      // Known before the payment goes out: one whose answer is lost can be found later, and the app that asked is told then.
      setPaidFrom(feePayerKp.publicKey())

      const keyId = walletLocal.getItem('invisible_wallet_key_id')
      if (!keyId) throw new PasskeyCeremonyError('refused', PASSKEY_NO_CREDENTIAL_MESSAGE)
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

      if (reviewed) {
        const { to: { network: on, address }, asset, amount: units } = reviewed
        const known = paidBefore.filter(({ is }) => is === 'landed').map(({ hash }) => hash)
        const payment = { network: on, address, amount: units, key: feePayerKp, known, onSending: sending }
        let hash: string
        if (behindAddress(address)?.kind === 'account') {
          // A pay link is Veil's own, and is paid where those are open.
          if (reviewed.asked && !depositsAreOpen(on)) throw new Error(`${DEPOSITS_CLOSED} Nothing was paid.`)
          hash = await paySpendingAddress({ ...payment, asset, veilFee: veilFee ?? null })
        } else {
          const takes = asDepositAsset(asset, on)
          if (!takes) throw new Error('A deposit address cannot be paid in this asset. Nothing was paid.')
          hash = await payDepositAddress({ ...payment, asset: takes })
        }
        setTxHash(hash)
        // The spending account paid. The wallet's own contract signed nothing, so nothing was linked to this website.
      } else if (inDoubt(destination, network.name)) {
        throw new Error(ONE_IN_DOUBT)
      } else if (destination.startsWith('G') && destination.length === 56) {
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
        // first: if the balance only covers one of them, the one they asked for
        // is the one that happens, and the whole transaction fails rather than
        // taking a fee for a payment that did not go out.
        //
        // Only for an account (here and in paySpendingAddress). The Soroban path
        // below is a single `transfer` invocation, and a Stellar transaction may
        // carry at most one Soroban operation, so there is nowhere to put a second
        // payment there. Unaffordable means no fee, not a blocked payment.
        const feeOperation = veilFeeOperation(account, formatUnits(unitsOf(amount) ?? 0n), veilFee, inclusionFee())
        if (feeOperation) builder.addOperation(feeOperation)

        await applyTxDeadline(builder, horizonServer)
        const tx = builder.build()
        tx.sign(feePayerKp)
        const hash = await submitClassic(horizonServer, tx, (hash) => keeping(hash, tx))
        settlePaid(hash, 'landed')
        noteCashOutPaid(destination, hash)
        setTxHash(hash)
        // TODO(#1003): remove platform limitation call when multi-origin contract ships
        markFirstSpendCompleted(walletSession.getItem('invisible_wallet_address') || walletLocal.getItem('invisible_wallet_address'))
      } else {
        const rpcServer     = new SorobanRpc.Server(network.rpcUrl)
        const feePayerAcct  = await rpcServer.getAccount(feePayerKp.publicKey())
        const sacContract   = new Contract(selectedAsset?.contractId ?? getNativeAssetContractId())

        const builder = new TransactionBuilder(feePayerAcct, {
          fee: inclusionFee(),
          networkPassphrase: network.networkPassphrase,
        })
          .addOperation(sacContract.call(
            'transfer',
            nativeToScVal(feePayerKp.publicKey(), { type: 'address' }),
            nativeToScVal(destination,            { type: 'address' }),
            nativeToScVal(unitsOf(amount)!,       { type: 'i128' }),
          ))
          // No memo: Stellar takes none here, and the form says so (memoProblem).
        await applyTxDeadline(builder, horizonServer)
        const tx = builder.build()

        const sim = await rpcServer.simulateTransaction(tx)
        if (SorobanRpc.Api.isSimulationError(sim)) {
          throw notSent(sim.error)
        }
        const signed = signCall(assembleCall(tx, sim), feePayerKp)

        const hash = await sendAndWait(rpcServer, signed, 'send', (hash) => keeping(hash, tx))
        settlePaid(hash, 'landed')
        setTxHash(hash)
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
      if (kept) settlePaid(kept, 'gone')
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
      const why = horizonErrorMessage(err) ?? passkeyErrorMessage(err)
      // With a deposit address nothing was sent before this, or the payment's own words say what became of it.
      setErrorMsg(reviewed && !/nothing (more )?(was|moved)/i.test(why) ? `${why} Nothing was paid.` : why)
      setStep('error')
    } finally {
      sendingNow.current = false
      endTx()
      link.release()
    }
  }

  /** Meant as an address, and not one: a part of it, with a space in it, or in small letters. */
  const notRight = leftAs === recipient && !deposit && /^[GCMW][A-Z2-7\s]+$/i.test(recipient)
    && !StrKey.isValidEd25519PublicKey(recipient) && !StrKey.isValidContract(recipient)

  /** What the memo field shows: the first reason the memo cannot be sent, if any. */
  const memoFieldError = memo ? memoProblem() : null
  /** NaN for what is not an amount: "1 000" is not 1. */
  const amtNum = unitsOf(amount) === null ? NaN : Number(amount)
  const unitUsd = selectedAsset ? (prices[assetKey(selectedAsset)] ?? null) : null
  const worth =
    unitUsd != null && Number.isFinite(amtNum) && amtNum > 0
      ? `≈ ${formatFiat(amtNum * unitUsd, currencyCode, fxRate)}`
      : ''
  /** The bid is for each operation, and Veil's own fee is a second one. */
  const bid = formatTxAmount(((Number(inclusionFee()) * (step !== 'form' && veilFee ? 2 : 1)) / 10_000_000).toFixed(7))

  /** From the check on, what was put before the person. The form behind it can still change: its balances are read again. */
  const paying = step === 'form' ? null : reviewed
  // What a contract is paid is mostly for what it stores, which Stellar works out as it is sent. What it took on testnet on 23 December 2026: 0.0007 to 0.0163 XLM.
  const feeSaid = wallet ? onDeposits().feeSaid : setAside > 0 ? 'Usually less than 0.02 XLM' : `${bid} XLM`
  const code = paying?.asset.code ?? selectedAsset?.code ?? ''
  const said = paying ? figure(paying.amount) : formatTxAmount(amount)
  const held = selectedAsset ? parseFloat(selectedAsset.balance) : 0
  const most = selectedAsset ? maxSendable(selectedAsset, setAside) : 0
  const issuer = paying ? paying.asset.issuer : selectedAsset?.issuer ?? null
  const issuerName = issuer ? getRegisteredAsset(code, issuer)?.issuerName ?? null : null
  const canPickAsset = !assetLocked && assets.length > 1
  /** Who is being paid, where there is more to call them than their address. */
  const payee = recipient.includes('*') ? recipient : contacts.find((c) => c.address === destination)?.name ?? null

  // A share of what can be sent, not of what is held: 75% of a balance that is
  // 70% reserve is a transaction the network refuses.
  function sendShare(part: number) {
    const atOnce = (asDeposit && onDeposits().mostAtOnce) || Infinity
    if (selectedAsset) setAmount((Math.floor(Math.min(most * part, atOnce) * 1e7) / 1e7).toFixed(7).replace(/\.?0+$/, ''))
  }

  /** What the person calls the wallet or the account behind the address. */
  const behind = paysTo ? contacts.find((c) => c.address === paysTo.is)?.name : undefined
  const payableIn = asDeposit && selectedAsset ? asDepositAsset(selectedAsset) : null
  const notInThis = asDeposit && selectedAsset && !payableIn
  const overAtOnce = payableIn && tooMuchAtOnce(getNetworkName(), payableIn, unitsOf(amount) ?? 0n)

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
        if (!validateForm()) return
        setReviewed(deposit ? depositToReview() : null)
        setStep('confirm')
      }}
    >
      <h2 ref={formHeading} tabIndex={-1} className="sr-only">Your payment</h2>
      {askedFor}
      {requestError && (
        <p role="alert" className="veil-error">
          Payment request refused. {requestError}
        </p>
      )}

      {elsewhere && <DepositElsewhere request={elsewhere} />}

      {walletOffer && myWallet && (
        <HeldInWallet asset={walletOffer} wallet={myWallet} to="pay with it" moving={isMoving} error={moveError} onMove={() => void handleMoveFromWallet(walletOffer)} />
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
                  if (picked) {
                    setSelectedAsset(picked)
                    setDepositIn(null)
                    // What they pick stands, also when the balances are read again.
                    setRequestedAsset(null)
                  }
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
            type="text"
            autoComplete="off"
            inputMode="decimal"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(typedAmount(e.target.value))}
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
        {depositLacks && (
          <p role="alert" className="veil-error mt-3">
            This payment needs about {onDeposits().room} XLM free for its fee, and what is not used comes back. Your spending account has{' '}
            {depositLacks.free > 0 ? `${formatTxAmount(depositLacks.free.toFixed(7))} XLM free` : 'no XLM free'}. Add some XLM to it first.
          </p>
        )}
        {feeLacks && (
          <p role="alert" className="veil-error mt-3">
            You need {bid} XLM for the network fee, and your spending account has {freeXlm >= 0.000001 ? `${formatTxAmount(freeXlm.toFixed(6))} XLM free` : 'no XLM free'}. Add some XLM to it first.
          </p>
        )}
        {overAtOnce && <p role="alert" className="veil-error mt-3">{overAtOnce}</p>}
        {selectedAsset && !depositLacks && (most > 0 || ((deposit || setAside > 0) && unread === null)) && amtNum > most && (
          <p role="alert" className="veil-error mt-3">
            {most > 0 || held > 0 ? 'That is more than you can send.' : `You have no ${code} to send. Choose another asset, or get some ${code} first.`}
          </p>
        )}
        {amount !== '' && Number(amount) !== 0 && !/^[0.]*$/.test(amount) && unitsOf(amount) === null && (
          <p role="alert" className="veil-error mt-3">
            Write the amount in numbers, like 12.5, with at most 7 decimals.
          </p>
        )}
        {notInThis && (
          <p role="alert" className="veil-error mt-3">
            A deposit address is paid in XLM, USDC or EURC. Choose one of them.
          </p>
        )}
        {held - most > 0.00001 && (
          <p className="veil-hint">
            {formatTxAmount((held - most).toFixed(2))} {code} {selectedAsset?.issuer ? 'is held by your open offers' : <>stays behind for the network&apos;s reserve and fee</>}.
            {setAside > 0 && !selectedAsset?.issuer && ' What the fee does not use comes back.'}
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
          placeholder={depositsAreOpen() ? 'Address, link or name*domain' : 'G…, C…, M… or name*domain'}
          value={recipient}
          onPaste={() => { pasting.current = true }}
          onBlur={() => setLeftAs(recipient)}
          onChange={(e) => {
            const text = e.target.value.trim()
            if (pasting.current) setLeftAs(text)
            pasting.current = false
            const payLink = readDepositLink(text)
            setImgError(null)
            // The link itself never stays in the field: its address does, or nothing when it is refused.
            if (payLink) {
              if (!fillInDeposit(payLink, setLinkError)) setRecipient('')
              return
            }
            payTo(text)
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
          {linkError && <p className="veil-error mt-2">{linkError}</p>}
          {deposit && !deposit.ok && <p className="veil-error mt-2">{deposit.reason}</p>}
          {notRight && <p className="veil-error mt-2">This address is not right. Copy the whole of it again.</p>}
          {wallet && paidWallet.is !== 'ready' && <PayeeNote is={paidWallet.is} again={paidWallet.again} />}
          {account && <AccountNote reading={paidAccount.is === 'reading'} unknown={paidAccount.is !== 'reading' && paidAccount.is?.is === 'unknown'} why={accountWhy} again={paidAccount.again} />}
          {memoGone && <p className="veil-hint" role="status">The memo you typed was taken out.</p>}
          {deposit?.ok && paysTo?.kind === 'account' && (
            <NumberedTo to={paysTo} contact={behind} deposit={asDeposit} own={ownAccount} />
          )}
          {deposit?.ok && (
            <DepositTo
              to={deposit}
              asked={depositRequest}
              already={already}
              doubt={doubt}
              paid={justPaid}
              contact={behind}
              pays={(() => {
                const units = unitsOf(amount)
                return selectedAsset && units !== null ? { asset: selectedAsset, amount: units } : null
              })()}
            />
          )}
        </div>
      </div>

      {/* An address with a number in it takes no memo, so it is offered none. One that is there already is shown, to be taken out. */}
      {(!deposit || memo) && <div>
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
      </div>}

      <dl className="veil-rows">
        <div>
          <dt>You keep</dt>
          <dd>
            {selectedAsset ? `${formatTokenAmount(Math.max(0, held - (amtNum > 0 && !ownAccount ? amtNum : 0)))} ${code}` : <Pending />}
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
          <dd>{feeSaid}</dd>
        </div>
      </dl>

      <div className="veil-form__go">
        {assetLocked && requestedAsset && (
          <p className="veil-hint">
            {connectAppName ? `${connectAppName} asked for ${requestedAsset.code}, so this can` : `This cash-out is priced in ${requestedAsset.code} and can`} only be paid in {requestedAsset.code}.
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
      amount={said}
      unit={code}
      go={
        <>
          <button type="button" className="btn-gold" onClick={handleSend} disabled={veilFee === undefined || doubt !== null}>
            Confirm &amp; sign
          </button>
          <button type="button" className="btn-ghost" onClick={() => setStep('form')}>
            Edit
          </button>
        </>
      }
    >
      {askedFor}
      {connectPay?.request.type === 'pay' && !isWhatWasAsked(connectPay.request) && (
        <p role="alert" className="veil-error">
          This is not the payment that {connectAppName} asked for. That is {formatTxAmount(connectPay.request.amount)} {connectPay.request.asset} to{' '}
          <span className="veil-mono">{shortAddress(connectPay.request.to)}</span>. If you sign this one, {connectAppName} will not count it.
        </p>
      )}
      <dl className="veil-rows">
        <div>
          <dt>To</dt>
          <dd>
            {payee && <p className="mb-1">{payee}</p>}
            <WholeAddress value={paying?.to.address ?? destination} />
          </dd>
        </div>
        {paying && (
          <>
            {paysTo?.kind === 'account' ? (
              <WhoseAccount to={paysTo} contact={behind} />
            ) : (
              <div>
                <dt>The wallet it pays</dt>
                <dd><WhoseWallet to={paying.to} contact={behind} /></dd>
              </div>
            )}
            <AskedRows to={paying.to} asked={paying.asked} />
          </>
        )}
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
          <dd>{feeSaid}</dd>
        </div>
        {veilFee !== null && (
          <div>
            <dt>Veil&apos;s fee</dt>
            <dd>{veilFee ? `${formatTxAmount(veilFee.amount)} ${veilFee.assetCode}` : <Pending />}</dd>
          </div>
        )}
      </dl>
      {doubt ? <OnItsWay doubt={doubt} /> : <JustPaid paid={justPaid} />}
      {ownAccount && paysTo && <PaysYourself to={paysTo} />}
      {paying && <Careful asked={paying.asked} already={already} pays={paying} />}
      {paying && setAside > 0 && (
        <p className="veil-hint">
          Stellar sets aside about {setAside} XLM for the fee while you pay. What is not used comes back at once.
        </p>
      )}
      {/* TODO(#1003): remove platform limitation warning when multi-origin contract ships */}
      {isFirstSpendNotice && !paying && (
        <p id="first-spend-limitation-notice" role="note" className="veil-note">
          {FIRST_SPEND_LIMITATION_MESSAGE}
        </p>
      )}
    </Stage>
  )

  const wait = txHash ? (
    <Stage is="wait" title="Sending" amount={said} unit={code}>
      <p className="veil-text">Your payment is on its way. Waiting for Stellar to confirm it.</p>
      <p><TxLink hash={txHash} /></p>
    </Stage>
  ) : (
    <Stage is="wait" title="Waiting for your passkey" amount={said} unit={code}>
      <p className="veil-text">Approve it, and Veil sends the payment.</p>
    </Stage>
  )

  // Where the payer and the person who asked both see it come in.
  const payPageLink = paying && (paying.asked || !account) && (
    <p>
      <a href={payPath(paying.asked ?? paying.to)} target="_blank" rel="noopener" className="veil-link">
        See it on the pay page <ArrowUpRight size={18} aria-hidden="true" />
      </a>
    </p>
  )

  const done = (
    <Stage
      is="done"
      title="Sent"
      amount={said}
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
      {paying?.asked?.note && <p className="veil-text">For <q dir="auto">{paying.asked.note}</q></p>}
      {txHash && <p><TxLink hash={txHash} /></p>}
      {payPageLink}
    </Stage>
  )

  const unconfirmed = (
    <Stage
      is="check"
      title="Sent, not confirmed yet"
      amount={said}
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
      <p role="status" className="veil-text">
        {onDeposits().name} has not said yet whether it went through. Veil goes on looking, and says it here. Until then, do not pay it again.
      </p>
      {txHash && <p><TxLink hash={txHash} /></p>}
      {payPageLink}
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
                  <button type="button" className="veil-row cursor-pointer" onClick={() => payTo(address)}>
                    {name && <span className="font-semibold">{name}</span>}
                    {/^[WM]/.test(address) && <span className="font-semibold">Deposit address</span>}
                    <span className={`veil-mono ${name || /^[WM]/.test(address) ? 'text-muted' : ''}`}>{shortAddress(address)}</span>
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
        step={step === 'signing' && txHash ? 'sending' : step}
        title={<Shout lines={['Send', 'money *']} thing="card" />}
        lead="To any Stellar address. It arrives in seconds, and it can’t be undone."
        side={beside}
      >
        {{ form, confirm: check, signing: wait, done, unconfirmed, error: failed }[step]}
      </Job>

      {showPicker && (
        <ContactPicker
          onSelect={(contact) => { payTo(contact.address); setShowPicker(false) }}
          onClose={() => setShowPicker(false)}
        />
      )}

      {showScanner && (
        <QrScanner
          also={depositScan}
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
