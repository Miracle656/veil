'use client'

import { filterPlainAssetBalances, type HorizonBalanceEntry } from '@/lib/lpPositions'
import { spendableNativeXlm } from '@/lib/reserves'
import { inclusionFee } from '@/lib/fees'
import { fetchPlatformFee, type PlatformFee } from '@/lib/platformFee'
import { canAffordSdexSwapFee } from '@/lib/sdexSwapFeeAttach'
import { loadPayingAccount } from '@/lib/horizonError'
import { Pending, TokenIcon } from '@/components/ui/primitives'
import { AssetMenu, shortIssuer } from '@/components/AssetMenu'
import { Row } from '@/components/defi/screen'
import { Shout, type ShoutThing } from '@/components/defi/Shout'
import { PairPrice } from '@/components/swap/PairPrice'
import { YouHave } from '@/components/swap/YouHave'
import { formatHeld, formatTokenAmount, formatTxAmount } from '@/lib/formatTxAmount'
import { priceOf } from '@/lib/pairPrice'
import { fairPrice, lossOf, type Loss } from '@/lib/fairPrice'
import { readSwapReceipt, type SwapReceipt } from '@/lib/swapReceipt'
import { within } from '@/lib/timeLimit'
import { typedAmount } from '@/lib/typedAmount'
import { balanceUnits, freeXlm } from '@/lib/yield/spending'
import { ArrowDownUp, ChevronDown } from 'lucide-react'
import {
  assetKey,
  boughtWith,
  linkedWish,
  onceHeld,
  paidWith,
  resolveFlip,
  toDestAsset,
  type StellarAsset,
  type Wish,
} from './direction'
import { DID_NOT, NOT_OPEN, refusalOf, type Refusal } from './refusals'
import {
  checkSwapAsset,
  classicAsset,
  NATIVE,
  noRouteMessage,
  pathPaysOut,
  swapDestinations,
  swapRouteInput,
  type SwapAsset,
} from '@/lib/swapAssets'
import { getAssetIssuer, getRegisteredAsset } from '@/lib/assets'
import { checkSwap, leastOf } from '@/lib/swapCheck'
import { LastSwapError, forgetTrade, keepTrade, sentTrade, settleSwapBefore, tradeOutcome, type SentTrade } from '@/lib/unconfirmed'
import { formatUnits, parseUnits } from '@/lib/yield/units'
import { useState, useEffect, useCallback, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import Link from 'next/link'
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
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { getNetwork } from '@/lib/network'
import { beginTx, endTx } from '@/lib/txState'
import { takeLinkOut } from '@/lib/linkInAddress'
import { applyTxDeadline } from '@/lib/txValidity'
import { requirePasskey } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import { submitClassic } from '@/lib/submitClassic'
import { LOOK_LIMIT_MS, UnconfirmedTransactionError, withTimeLimit } from '@/lib/txUnconfirmed'
import { Job, Stage, TxLink } from '@/components/ui/Job'
import {
  getSoroswapQuote,
  buildSoroswapSwapXdr,
  type SwapQuote,
} from '@/lib/soroswap'

const network = getNetwork()

// ── Constants ──────────────────────────────────────────────────────────────────
const DEBOUNCE_MS = 600
/** The check opens with a price that is no older than this. */
const PRICE_STANDS_MS = 30_000
/** How long a price that is here waits for the market price. */
const MARKET_LIMIT_MS = 2_000
/** What the receive side offers: XLM and each registered asset on this network, issuer included. */
const DESTINATIONS = swapDestinations(network.name)

function toSwapAsset(a: StellarAsset): SwapAsset {
  return { code: a.code, issuer: a.issuer ?? null }
}

const SLIPPAGE_OPTIONS = [
  { label: '0.1%', bps: 10 },
  { label: '0.5%', bps: 50 },
  { label: '1%', bps: 100 },
]
/** What Stellar keeps aside, in XLM's smallest units, for each coin an account holds. */
const COIN_RESERVE = 5_000_000n
/** XLM that a swap leaves for the fees of the next ones, so that what was bought can be swapped back. */
const FEES_AHEAD = 1_000_000n
/** Parts of the most that can be swapped. */
const PARTS = [25n, 50n, 75n, 100n]

/** `passkey` until it is approved, and `sending` from there on. */
type Step = 'form' | 'confirm' | 'passkey' | 'sending' | 'done' | 'unconfirmed' | 'error'

/** What is offered for an amount. In smallest units. */
interface Price {
  gets: bigint
  /** The least that is accepted. */
  least: bigint
  /** The router's quote, or null on Stellar's own exchange. */
  quote: SwapQuote | null
  /** The way through Stellar's own exchange. */
  path: Asset[]
  /** What is worth knowing when it is from there and not from the router. */
  note: string
  /** What it loses against the market price. On the main network. */
  loss?: Loss
}

/** A price, or why there is none. */
interface Answer {
  price?: Price
  why?: string
  /** Nobody answered, so it can be asked for again. */
  silent?: boolean
}

/** The swap as the check shows it. This is what is signed, and nothing else. */
interface Reviewed extends Price {
  from: StellarAsset
  to: StellarAsset
  /** In smallest units. */
  pays: bigint
  /** Another coin is held for the first time, which is one step more. */
  first: boolean
  /** Veil's own fee; undefined while it is asked for. */
  veilFee: PlatformFee | null | undefined
}

/** A swap that was sent before the page was opened, and that nobody confirmed yet. */
interface Left extends SentTrade {
  pays: bigint
  from: { code: string }
  to: StellarAsset
}

const MOVED = 'The price has moved since this was shown, so nothing was sent. Look at the new price, then try again.'

/** The key that signs, when it is open in this browser. */
const signingKey = () => walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')

/** The account that swaps. Its address is known here also when its key is not. */
function spendingAddress(): string | null {
  const secret = signingKey()
  const address = secret ? Keypair.fromSecret(secret).publicKey() : walletLocal.getItem('veil_signer_public_key')
  return address?.startsWith('G') ? address : null
}

/** The swap that is still open, read from the words it was kept with: "12.5 USDC for XLM". */
function leftOpen(): Left | null {
  const address = walletSession.getItem('invisible_wallet_address') && spendingAddress()
  const kept = address ? sentTrade(network.name, address, 'swap') : null
  const [, amount = '', from, code] = /^(\S+) (\S+) for (\S+)$/.exec(kept?.what ?? '') ?? []
  const [pays, to] = [parseUnits(amount), DESTINATIONS.find((d) => d.code === code)]
  return kept && pays && to ? { ...kept, pays, from: { code: from }, to: toDestAsset(to) } : null
}

/** What a link asks for: /swap?from=XLM&to=USDC&amount=10. */
const wishOf = (search: string) => linkedWish(search, DESTINATIONS, (code) => getAssetIssuer(code, network.name))

/** A bid in XLM for each of `steps`, as the network may take it. */
const bidFor = (steps: number) => formatUnits(BigInt(inclusionFee()) * BigInt(steps))

/** Each step has its own bid. What a call of the router takes is worked out as it is sent. */
const steps = (first: boolean, veil: boolean) => 1 + (first ? 1 : 0) + (veil ? 1 : 0)
const networkFee = (router: boolean, count: number) => (router ? 'usually under 0.02 XLM' : `up to ${bidFor(count)} XLM`)

/** "8,641.3992 XLM": every digit of it. */
const said = (units: bigint, code: string) => `${formatTxAmount(formatUnits(units))} ${code}`
/** "8,641.3992": no more digits than are read at a glance. */
const about = (units: bigint) => formatTokenAmount(formatUnits(units))
/** "1 USDC is 8.6414 XLM". */
const rateSaid = (pays: bigint, gets: bigint, from: string, to: string, is = 'is') => `1 ${from} ${is} ${priceOf(Number(gets) / Number(pays))} ${to}`

/**
 * Who issued a coin. Every place a swap names one says it too, so that the
 * person can see which of the eight called USDT0 they are trading (#793).
 */
function issuedBy({ code, issuer }: StellarAsset): string | null {
  if (!issuer) return null
  const known = getRegisteredAsset(code, issuer)
  return `${known ? known.issuerName : 'Not checked by Veil'}, ${shortIssuer(issuer)}`
}

/** A coin and who issued it, in a line, for the check. */
const issuerRow = (coin: StellarAsset) => coin.issuer && <Row label={`${coin.code} is from`}>{issuedBy(coin)}</Row>

/** Why a coin is listed but cannot be picked: it has the name of one that Veil knows, and is not that one. */
const shut = (coin: StellarAsset) =>
  checkSwapAsset(toSwapAsset(coin), network.name).ok ? undefined : `Not the ${coin.code} that Veil knows, so it can’t be swapped`

const isCoin = (code: string): code is 'XLM' | 'USDC' => code === 'XLM' || code === 'USDC'
/** "Swap USDC / for XLM", with the coin that is bought standing in it. A long code has no room there. */
function title(from: string, to: string): ReactNode {
  if (from.length > 5 || to.length > 5) return <Shout lines={['Swap', 'coins *']} thing="XLM" />
  const thing: ShoutThing | undefined = isCoin(to) ? to : undefined
  return <Shout lines={[`Swap ${from}`, `for ${to}${thing ? ' *' : ''}`]} thing={thing} />
}

/** Under the price on the check. */
function besideMarket({ lost }: Loss): string {
  if (lost === null) return 'Veil could not work out the market price just now, so it cannot tell whether this one is good.'
  return lost < 0.005 ? 'At the market price' : `${lost.toFixed(2)}% under the market price`
}

/** The page round each of its steps. */
const Frame = (job: Omit<ComponentProps<typeof Job>, 'lead'>) => (
  <div className="veil-swap">
    <Job lead="In seconds, at a price you see first." {...job} />
  </div>
)

/** Where the sums would stand. */
const Unread = ({ again }: { again: () => void }) => (
  <p role="alert" className="veil-error">
    Veil could not read what you have.{' '}
    <button type="button" className="veil-inline" onClick={again}>
      Try again
    </button>
  </p>
)

/**
 * What is offered for `pays` of a coin: by Soroswap first, else on Stellar's own exchange.
 *
 * Both are asked about exactly one pair: the SAC derived from each asset's
 * code:issuer for Soroswap, `new Asset(code, issuer)` for the classic DEX
 * (#793). The DEX is tried only when Soroswap is unavailable or has no route,
 * never after Soroswap answered about a different asset, and a pair neither
 * venue can route is reported as such, not quoted as something else.
 */
async function priceFor(pays: bigint, from: StellarAsset, to: StellarAsset, slippageBps: number): Promise<Answer> {
  const route = swapRouteInput(toSwapAsset(from), toSwapAsset(to), network.name, network.networkPassphrase)
  if (!route.ok) return { why: route.reason }
  // Asked for at the same moment as the price. What a coin costs on the test network is made up.
  const market = network.name === 'mainnet' ? fairPrice(network.horizonUrl, route.from, route.to) : null
  const offer = async (gets: bigint, by: Pick<Price, 'quote' | 'path' | 'note'>, theirs?: unknown): Promise<Answer> => {
    const least = leastOf(gets, slippageBps, theirs)
    if (!least) return { why: 'That is too little to swap.' }
    const loss = market ? lossOf(route.to, pays, gets, await within(market, MARKET_LIMIT_MS)) : undefined
    return { price: { gets, least, loss, ...by } }
  }

  const soroswap = await getSoroswapQuote({
    tokenIn: route.tokenIn,
    tokenOut: route.tokenOut,
    amountIn: pays.toString(),
    slippageBps,
    feePayerAddress: spendingAddress() ?? '',
  })
  if (soroswap.ok) {
    const { quote } = soroswap
    return offer(BigInt(quote.amountOut), { quote, path: [], note: '' }, quote.rawQuote?.otherAmountThreshold)
  }
  if (soroswap.kind === 'mismatch') return { why: soroswap.reason }
  try {
    const { records } = await withTimeLimit(
      new Server(network.horizonUrl).strictSendPaths(classicAsset(route.from), formatUnits(pays), [classicAsset(route.to)]).call(),
      LOOK_LIMIT_MS,
    )
    // Only a path that pays out the asset asked for is a quote for it.
    const best = records.find((r) => pathPaysOut(r, route.to))
    if (!best) return { why: noRouteMessage(route.from, route.to, formatTxAmount(formatUnits(pays))) }
    const path = best.path.map((p) => (p.asset_type === 'native' || !p.asset_code ? Asset.native() : new Asset(p.asset_code, p.asset_issuer)))
    return offer(parseUnits(best.destination_amount) ?? 0n, { quote: null, path, note: soroswap.reason })
  } catch (err) {
    console.error('SDEX pathfind error', err)
    return { why: 'Veil could not get a price just now. Check your connection.', silent: true }
  }
}

// ── Swap Page ─────────────────────────────────────────────────────────────────
/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(
  SwapPage,
  <Frame title={title('XLM', 'USDC')} step="opening">
    <Stage is="wait" title="Opening Swap">
      <p className="veil-text">One moment.</p>
    </Stage>
  </Frame>,
)

function SwapPage() {
  const router = useRouter()
  useInactivityLock()
  /** One that nobody confirmed is what the page is about first. */
  const [left] = useState(leftOpen)
  const [step, setStep] = useState<Step>(left ? 'unconfirmed' : 'form')

  // The account
  const [sourceBalances, setSourceBalances] = useState<StellarAsset[]>([])
  /** How the reading of it went. `none`: it is not on the ledger, because nothing was ever paid into it. */
  const [account, setAccount] = useState<'reading' | 'read' | 'none' | 'unread'>('reading')
  /** Counts the readings, so that a slow one never takes the place of a newer. */
  const readings = useRef(0)

  // The form
  const [wish, setWish] = useState(() => wishOf(''))
  // Which coin list is open: the pay side's, the receive side's, or neither.
  const [picker, setPicker] = useState<'in' | 'out' | null>(null)
  const closePicker = useCallback(() => setPicker(null), [])
  const payChipRef = useRef<HTMLButtonElement>(null)
  const receiveChipRef = useRef<HTMLButtonElement>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const haveRef = useRef<HTMLDivElement>(null)
  const [slippageBps, setSlippageBps] = useState(50)
  const [showSlippage, setShowSlippage] = useState(false)

  /** The last answer to what a swap would give, with what was asked and when. */
  const [answer, setAnswer] = useState<(Answer & { asked: string; at: number }) | null>(null)
  /** What was asked when Review was pressed on an old price: the check opens once a new one is here. */
  const [wanted, setWanted] = useState<string | null>(null)

  /** What is on the check, from the moment it opens. */
  const [reviewed, setReviewed] = useState<Reviewed | null>(null)
  /** Two presses can come before the first is drawn. */
  const swappingNow = useRef(false)
  /** The passkey was closed, and the check is there again. */
  const [unused, setUnused] = useState(false)

  const [failure, setFailure] = useState<Refusal | null>(null)
  const [txHash, setTxHash] = useState(left?.hash ?? null)
  /** The last one that was sent here. The one that is kept can be another window's, sent at the same moment. */
  const lastSent = useRef<SentTrade | null>(left)
  /** What came of it: undefined while the ledger is read, null when it could not be. */
  const [receipt, setReceipt] = useState<SwapReceipt | null>()
  /** Counts how often it was asked for again. */
  const [looks, setLooks] = useState(0)

  const server = new Server(network.horizonUrl)

  // A swap handed over by the agent. While the page is first drawn, the address
  // can still be the one of the page before.
  useLayoutEffect(() => setWish(wishOf(window.location.search)), [])

  // ── The account ──
  const readAccount = useCallback(async () => {
    const reading = ++readings.current
    const show = (how: 'read' | 'none' | 'unread', coins: StellarAsset[] = []) => {
      if (reading !== readings.current) return
      setSourceBalances(coins)
      if (how === 'read') setWish((now) => onceHeld(now, coins.filter((coin) => !shut(coin)), DESTINATIONS))
      setAccount(how)
    }
    setAccount('reading')
    try {
      const address = spendingAddress()
      if (!address) return show('none')
      const res = await withTimeLimit(fetch(`${network.horizonUrl}/accounts/${address}`), LOOK_LIMIT_MS)
      if (!res.ok) return show(res.status === 404 ? 'none' : 'unread')
      const data = await withTimeLimit(res.json(), LOOK_LIMIT_MS)
      const coins = filterPlainAssetBalances((data.balances ?? []) as (HorizonBalanceEntry & { selling_liabilities?: string })[])
      show('read', coins.map((b) => ({
        code: b.asset_type === 'native' ? 'XLM' : (b.asset_code as string),
        issuer: b.asset_issuer,
        balance: b.balance,
        free: formatUnits(b.asset_type === 'native' ? freeXlm(data) : balanceUnits(b.balance) - balanceUnits(b.selling_liabilities)),
      })))
    } catch (err) {
      console.error('Failed to fetch balances', err)
      show('unread')
    }
  }, [])

  useEffect(() => {
    if (!walletSession.getItem('invisible_wallet_address')) router.replace('/lock')
    else if (!left) void readAccount()
  }, [router, left, readAccount])

  // It is read again whatever became of a swap. One that went through is waited for, until the ledger has it (below).
  useEffect(() => {
    if (step === 'unconfirmed' || step === 'error') void readAccount()
  }, [step, readAccount])

  // ── The price ──
  // One belongs to the amount, the two coins and the room that it was asked for,
  // and counts for nothing else, however fast the next thing is pressed.
  const { from, to } = wish
  /** The coin on the pay side before it is known what there is: never the one that is wanted. */
  const paid = from ?? boughtWith(to, toDestAsset(NATIVE), DESTINATIONS)
  /** The coin that a price is asked for. In an empty account it is the one that is shown. */
  const priced = account === 'none' ? paid : from
  const amount = typedAmount(wish.typed).replace(/^\./, '0.')
  const pays = parseUnits(amount)
  const nothing = pays === null && Number(amount) === 0
  const asked = pays !== null && priced ? [pays, assetKey(priced), assetKey(to), slippageBps].join(' ') : null
  const came = answer?.asked === asked ? answer : null
  const price = came?.price
  const asking = pays !== null && !came && (priced ? true : account === 'reading')

  useEffect(() => {
    if (step !== 'form' || asked === null || came || pays === null || !priced) return
    let here = true
    const timer = setTimeout(async () => {
      const found = await priceFor(pays, priced, to, slippageBps)
      if (here) setAnswer({ ...found, asked, at: Date.now() })
    }, wanted === asked ? 0 : DEBOUNCE_MS)
    return () => {
      here = false
      clearTimeout(timer)
    }
    // `asked` names everything that the price depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, asked, !came])

  /** The answer that is here is one to nothing now, so another is asked for. How long its figure was still counts. */
  const askAgain = () => setAnswer((now) => now && { ...now, asked: '' })

  // ── What can be paid ──
  const flip = resolveFlip(from, to, sourceBalances, DESTINATIONS)
  /** Held for the first time: one step more, and 0.5 XLM that Stellar keeps aside while it is held. */
  const newCoin = !!to.issuer && !sourceBalances.some((b) => assetKey(b) === assetKey(to))
  const known = account === 'read'
  const xlm = sourceBalances.find((b) => !b.issuer)
  const [xlmHeld, xlmFree] = [balanceUnits(xlm?.balance), balanceUnits(xlm?.free)]
  const [held, free] = known && from ? [balanceUnits(from.balance), balanceUnits(from.free)] : [0n, 0n]
  /** XLM that it takes beside what is paid: the fee, and what is kept for a coin that is held for the first time. */
  const aside = BigInt(inclusionFee()) * BigInt(steps(newCoin, false)) + (newCoin ? COIN_RESERVE : 0n)
  const paysInXlm = !!from && !from.issuer
  const kept = paysInXlm ? aside + FEES_AHEAD : 0n
  /** The most that can be swapped, which is what Max fills in. */
  const most = free > kept ? free - kept : 0n
  const refused = known && from ? refusal() : null

  /** Why the network would refuse it whatever the price, before the passkey is asked for. In the figures of the account. */
  function refusal(): string | null {
    const [paid, bought] = [from!.code, to.code]
    const locked = xlmHeld - xlmFree
    if (!paysInXlm && xlmFree < aside) {
      const what = newCoin ? `the network fee and for holding ${bought}` : 'the network fee'
      const have = locked > 0n ? `You have ${said(xlmHeld, 'XLM')}, but ${xlmFree > 0n ? formatUnits(locked) : 'all'} of it has to stay in your account.` : `You have ${said(xlmHeld, 'XLM')}.`
      return `A swap needs ${said(aside, 'XLM')} for ${what}. ${have} Add some XLM first.`
    }
    if (pays === null || pays <= most) return null
    if (most > 0n) return `That is more than you can swap. The most is ${said(most, paid)}.`
    if (held === 0n) return `You have no ${paid} to swap. Choose another coin, or add some first.`
    if (!paysInXlm) return `You have ${said(held, paid)}, but all of it is held by your open offers, so there is nothing to swap.`
    const forCoin = newCoin && free > 0n ? ` and 0.5 for holding ${bought}` : ''
    return `You have ${said(held, paid)}, but Stellar keeps ${free > 0n ? formatUnits(locked) : 'all'} of it aside for your account${forCoin}, so there is nothing to swap. Add some XLM first.`
  }

  /** The key that signs is here. Without it the page can show a price and no more. */
  const open = !!signingKey()
  const tooFar = !!price?.loss?.tooMuch
  const ready = !!price && !tooFar && known && open && !refused

  // ── The check ──
  // Veil's fee is asked for as it opens, so that it is on the screen before
  // anybody confirms, and the one that is taken is the one that was shown.
  // It rides on this transaction as one more payment, on Stellar's own exchange
  // only and only when the swap pays in XLM: then no second balance is ever
  // needed to carry it. The router's swap is a single Soroban invocation, which
  // has no room for a second operation.
  function openCheck() {
    if (!from || pays === null || !price) return
    const carriesFee = !price.quote && paysInXlm && network.name === 'mainnet'
    const next: Reviewed = { ...price, from, to, pays, first: newCoin, veilFee: carriesFee ? undefined : null }
    setReviewed(next)
    setUnused(false)
    setStep('confirm')
    if (!carriesFee) return
    void fetchPlatformFee('XLM', Number(amount)).then((fee) => {
      const covered = fee && canAffordSdexSwapFee({
        spendableXlm: formatUnits(xlmFree),
        nativeAmountIn: formatUnits(pays),
        feeAmount: fee.amount,
        perOpBidStroops: Number(inclusionFee()),
        opsWithoutFee: next.first ? 2 : 1,
        addsTrustline: next.first,
      })
      // Only on the check it was asked for.
      setReviewed((now) => (now === next ? { ...next, veilFee: covered ? fee : null } : now))
    })
  }

  function review() {
    if (!ready) return
    if (Date.now() - came!.at < PRICE_STANDS_MS) return openCheck()
    setWanted(asked)
    askAgain()
  }

  // Review was pressed on an old price. The check opens with the new one, unless something was changed meanwhile.
  useEffect(() => {
    if (wanted === null || (wanted === asked && !came)) return
    setWanted(null)
    if (wanted === asked && ready) openCheck()
    // `openCheck` and `ready` are of the drawing that brought the price.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, asked, came])

  /** Back to the form. What could not be read of the account is asked for once more. */
  function toForm() {
    if (account === 'unread') void readAccount()
    setStep('form')
  }

  /** After a failed swap, with a price of now. */
  function tryAgain() {
    askAgain()
    toForm()
  }

  // One that nobody confirmed is asked about until it is known what became of it.
  useEffect(() => {
    const [address, sent] = [spendingAddress(), lastSent.current]
    if (step !== 'unconfirmed' || !address || !sent) return
    let here = true
    let timer: ReturnType<typeof setTimeout>
    const ask = async () => {
      const became = await tradeOutcome(network.name, sent)
      if (!here) return
      if (!became) {
        timer = setTimeout(ask, 4_000)
        return
      }
      forgetTrade(network.name, address, sent.hash, 'swap')
      if (became === 'went-through') return setStep('done')
      setFailure(DID_NOT)
      setStep('error')
    }
    void ask()
    return () => {
      here = false
      clearTimeout(timer)
    }
  }, [step])

  // Once it went through: what it gave and cost, and what is in the account now.
  useEffect(() => {
    if (step !== 'done') return
    const address = spendingAddress()
    const coin = (reviewed ?? left)?.to
    // Nothing is typed any more, so that no price is asked for behind the receipt.
    setWish((now) => ({ ...now, typed: '' }))
    // What was read of the account before this was known does not count.
    readings.current++
    setAccount('reading')
    let here = true
    const read = txHash && coin && address ? readSwapReceipt({ horizonUrl: network.horizonUrl, hash: txHash, account: address, coin: toSwapAsset(coin) }) : Promise.resolve(null)
    void read.then((found) => {
      // Also when nobody waits for the receipt: what was in the account is not there any more.
      // Until the ledger knows of the swap, that is what it would say.
      if (found) void readAccount()
      else setAccount('unread')
      if (here) setReceipt(found)
    })
    return () => { here = false }
  }, [step, txHash, reviewed, left, looks, readAccount])

  /** From the receipt to an empty form. */
  function swapAgain() {
    setTxHash(null)
    setReviewed(null)
    setReceipt(undefined)
    toForm()
  }

  // ── Swap Execution ──
  const loadAccount = (address: string) => loadPayingAccount(() => withTimeLimit(server.loadAccount(address), LOOK_LIMIT_MS))

  async function handleSwap() {
    if (!reviewed || reviewed.veilFee === undefined || swappingNow.current) return
    swappingNow.current = true
    const { from, to, pays, least, veilFee } = reviewed
    beginTx()
    const link = takeLinkOut()
    /** Just before it is sent: from here on it may go through, and no other is made before it is known what became of it. */
    let sent: { account: string; hash: string } | null = null
    const sending = (account: string, hash: string, until: number | null) => {
      lastSent.current = { hash, until, what: `${formatUnits(pays)} ${from.code} for ${to.code}` }
      keepTrade(network.name, account, lastSent.current, 'swap')
      sent = { account, hash }
      link.spent()
      setTxHash(hash)
    }
    const known = () => { if (sent) forgetTrade(network.name, sent.account, sent.hash, 'swap') }
    setTxHash(null)
    setUnused(false)
    setStep('passkey')
    try {
      const signerSecret = signingKey()
      if (!signerSecret) {
        setFailure(NOT_OPEN)
        setStep('error')
        return
      }
      const signerKeypair = Keypair.fromSecret(signerSecret)
      const signerPubKey = signerKeypair.publicKey()

      await settleSwapBefore(network.name, signerPubKey)
      await requirePasskey()
      setStep('sending')

      // The pair is re-checked at submit, not trusted from when it was quoted.
      const route = swapRouteInput(
        toSwapAsset(from),
        toSwapAsset(to),
        network.name,
        network.networkPassphrase,
      )
      if (!route.ok) throw new Error(route.reason)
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
          throw new Error('Soroswap could not build this swap, so nothing was sent. Try again.')
        }

        const check = (tx: Transaction) => checkSwap(tx, { account: signerPubKey, paid: source, pays, got: dest, least, networkPassphrase: network.networkPassphrase })

        // Where Stellar's own exchange is the best way, the router gives a payment
        // and no call. That one goes through Horizon, with a sequence and a bid of our own.
        const routed = TransactionBuilder.fromXDR(xdr, network.networkPassphrase)
        if (!('innerTransaction' in routed) && routed.operations.every(({ type }) => type !== 'invokeHostFunction')) {
          const builder = new TransactionBuilder(await loadAccount(signerPubKey), {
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
      const account = await loadAccount(signerPubKey)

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
        setUnused(true)
        setStep('confirm')
        return
      }
      // It was this very swap, most likely, so it is not one press away again.
      if (err instanceof LastSwapError && err.wentThrough) setWish((now) => ({ ...now, typed: '' }))
      setFailure(refusalOf(err, from.code, to.code))
      setStep('error')
    } finally {
      swappingNow.current = false
      endTx()
      link.release()
    }
  }

  // ── The two coins ──
  /** Pays with another of the coins held. The one that is being bought changes places with the one that was paid with. */
  function payWith(key: string) {
    const next = sourceBalances.find((b) => assetKey(b) === key)
    if (!next) return
    const turned = key === assetKey(to) ? flip?.nextDest : null
    setWish({ from: next, to: turned ?? boughtWith(next, to, DESTINATIONS), typed: wish.typed })
  }

  /** The form before the two coins last changed places, and after. */
  const lastTurn = useRef<[before: Wish, after: Wish] | null>(null)

  /** What would come back becomes what is paid. Turned back before there is a price, all is as it was. */
  function turn() {
    if (!flip) return
    const [before, after] = lastTurn.current ?? []
    if (before && after === wish && !price) return setWish(before)
    const next = { from: flip.nextSource, to: flip.nextDest, typed: price ? formatUnits(price.gets) : '' }
    lastTurn.current = [wish, next]
    setWish(next)
  }

  const usable = sourceBalances.filter((coin) => !shut(coin))

  function buy(key: string) {
    const next = DESTINATIONS.find((d) => assetKey(d) === key)
    if (!next) return
    const bought = toDestAsset(next)
    // Bought is the one that was paid with: another takes its place there.
    const paid = from && key === assetKey(from) ? paidWith(to, bought, usable) : from
    setWish({ from: paid, to: boughtWith(paid, bought, DESTINATIONS), typed: wish.typed })
  }

  // ── What is drawn ──
  const notNumber = pays === null && !nothing
  /** Under the amount: why it cannot be paid, or why it is not the one that a link asked for. */
  const amiss = refused ?? (wish.typed ? null : wish.why)
  /** Above the button: why there is nothing to review, or what is lost at this price. */
  const stopped: ReactNode = !open ? (
    <>
      Your spending account is not open in this browser. Go to <Link href="/dashboard" className="veil-inline">Home</Link> and tap “Set up fee-payer” first.
    </>
  ) : notNumber ? (
    'Write the amount in numbers, like 12.5 or 12,5, with at most 7 decimals.'
  ) : (
    came?.why ?? price?.loss?.word
  )
  const getsAbout = price ? about(price.gets) : nothing ? '0' : ''
  /** While a price is asked for, the letters keep the size that the last one gave them. */
  const lastGets = asking && answer?.price ? about(answer.price.gets) : getsAbout
  const longest = Math.max(wish.typed.length, lastGets.length)
  /** What of the coin cannot be swapped. */
  const behind = held > most ? `${about(held - most)} stays behind` : null

  const chip = (code: string) => (
    <>
      <TokenIcon code={code} size={24} alt="" />
      {code}
      <ChevronDown size={16} aria-hidden="true" />
    </>
  )

  const form = (
    <form
      className="veil-form on-sand"
      data-long={longest > 13 ? 'very' : longest > 9 || undefined}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        review()
      }}
    >
      <h2 className="sr-only">Your swap</h2>

      <div>
        <div className="veil-form__line">
          <label htmlFor="swap-amount">You pay</label>
          <div className="relative">
            <button
              ref={payChipRef}
              type="button"
              className="veil-chip"
              disabled={sourceBalances.length === 0}
              aria-haspopup="listbox"
              aria-expanded={picker === 'in'}
              aria-label={from ? `Paying with ${from.code}. Change coin` : 'Choose a coin to pay with'}
              onClick={() => setPicker((open) => (open === 'in' ? null : 'in'))}
            >
              {chip(paid.code)}
            </button>
            {picker === 'in' && (
              <AssetMenu
                placement="popover"
                label="Coin to pay with"
                anchorRef={payChipRef}
                // Keyed by code:issuer, so two holdings that share a code
                // stay two options. One that shares a REGISTERED code
                // without its issuer is listed but cannot be picked.
                options={sourceBalances.map((b) => ({
                  key: assetKey(b),
                  code: b.code,
                  issuer: b.issuer ?? null,
                  balance: known ? b.balance : null,
                  disabledReason: shut(b),
                }))}
                selectedKey={from ? assetKey(from) : null}
                onSelect={(option) => payWith(option.key)}
                onClose={closePicker}
              />
            )}
          </div>
        </div>
        <div className="veil-form__amount">
          <input
            ref={amountRef}
            id="swap-amount"
            className="veil-amount"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            aria-invalid={!!refused || notNumber || tooFar || (!!came?.why && !came.silent) || undefined}
            aria-describedby={[amiss && 'swap-refused', stopped && 'swap-error'].filter(Boolean).join(' ') || undefined}
            value={wish.typed}
            onChange={(e) => setWish({ from, to, typed: e.target.value })}
          />
        </div>
        {(known ? from : account === 'reading') && (
          <div className="veil-form__under">
            {from?.issuer ? <span>{issuedBy(from)}{behind && `. ${behind}`}</span> : behind && <span>{behind}</span>}
            {known && from ? (
              <span>
                {/* A phone has no room for the coin's name in this line, and the button above has it. */}
                {formatHeld(formatUnits(most))} <span className="max-sm:hidden">{from.code}</span> available
              </span>
            ) : (
              <span><Pending width="9em" label="Reading what you have" /></span>
            )}
          </div>
        )}
        {account === 'none' && open && (
          <p role="status" className="veil-hint">
            Your spending account has nothing in it yet.{' '}
            <Link href={network.name === 'testnet' ? '/dashboard' : '/receive'} className="veil-inline">
              {network.name === 'testnet' ? 'Get test money at Home' : 'Add some money'}
            </Link>{' '}
            first.
          </p>
        )}
        {account === 'unread' && (
          <div className="mt-3">
            <Unread again={() => { amountRef.current?.focus(); void readAccount() }} />
          </div>
        )}
        <div className="veil-form__picks">
          {PARTS.map((part) => (
            <button
              key={String(part)}
              type="button"
              className="veil-chip"
              disabled={most === 0n}
              aria-label={part === 100n ? 'The most you can swap' : `${part}% of the most you can swap`}
              onClick={() => setWish({ from, to, typed: formatUnits((most * part) / 100n) })}
            >
              {part === 100n ? 'Max' : `${part}%`}
            </button>
          ))}
        </div>
        {amiss && (
          <p id="swap-refused" role="alert" className="veil-error mt-3">
            {amiss}
          </p>
        )}
      </div>

      <div className="veil-swap__turn">
        <button
          type="button"
          aria-label={`Pay with ${to.code} and get ${paid.code} instead`}
          disabled={!flip}
          onClick={turn}
        >
          <ArrowDownUp size={20} aria-hidden="true" />
        </button>
      </div>

      <div>
        <div className="veil-form__line">
          <span>You get about</span>
          <div className="relative">
            <button
              ref={receiveChipRef}
              type="button"
              className="veil-chip"
              aria-haspopup="listbox"
              aria-expanded={picker === 'out'}
              aria-label={`Receiving ${to.code}. Change coin`}
              onClick={() => setPicker((open) => (open === 'out' ? null : 'out'))}
            >
              {chip(to.code)}
            </button>
            {picker === 'out' && (
              <AssetMenu
                placement="popover"
                label="Coin to receive"
                anchorRef={receiveChipRef}
                options={DESTINATIONS.map((d) => ({
                  key: assetKey(d),
                  code: d.code,
                  issuer: d.issuer ?? null,
                  balance: (known && sourceBalances.find((b) => assetKey(b) === assetKey(d))?.balance) || null,
                  disabledReason: known && !d.issuer && !usable.some((b) => b.issuer && balanceUnits(b.balance) > 0n) ? 'You have no other coin to swap for it' : undefined,
                }))}
                selectedKey={assetKey(to)}
                onSelect={(option) => buy(option.key)}
                onClose={closePicker}
              />
            )}
          </div>
        </div>
        <div className="veil-form__amount is-said">
          {/* As high without a figure as with one, so that nothing under it moves. */}
          <output aria-label="Amount you receive" aria-live="polite" htmlFor="swap-amount" className="veil-amount veil-swap__gets min-h-[1lh]" data-none={price ? undefined : ''}>
            {asking ? <Pending width="3.4em" /> : getsAbout}
            {price && <span className="sr-only"> {to.code}</span>}
          </output>
        </div>
        {to.issuer && <p className="veil-swap__from">{issuedBy(to)}</p>}
      </div>

      {/* The two that decide. What it goes through and what it costs is on the check. */}
      <dl className="veil-rows veil-swap__terms">
        <Row label="Price">
          {price ? rateSaid(pays!, price.gets, paid.code, to.code) : asking ? <Pending width="9em" label="Asking for a price" /> : <span className="veil-swap__later">{nothing ? 'Type an amount first' : asked && 'No price just now'}</span>}
        </Row>
        <div>
          <dt>Never less than</dt>
          {(price || asking) && <dd>{price ? said(price.least, to.code) : <Pending width="7em" />}</dd>}
          {/* On a line of its own, so that nothing under it moves when the price comes. */}
          <dd className="veil-form__aside">
            {slippageBps / 100}% below the price now{' '}
            <button type="button" className="veil-inline veil-swap__change" aria-label={showSlippage ? undefined : 'Change how far the price may drop'} aria-expanded={showSlippage} aria-controls="swap-room" onClick={() => setShowSlippage((v) => !v)}>
              {showSlippage ? 'Close' : 'Change'}
            </button>
          </dd>
        </div>
        {showSlippage && (
          <div id="swap-room" className="veil-swap__room">
            <dt id="swap-room-name">How far may the price drop?</dt>
            <dd>
              <div role="group" aria-labelledby="swap-room-name" className="veil-seg">
                {SLIPPAGE_OPTIONS.map((opt) => (
                  <button key={opt.bps} type="button" aria-pressed={slippageBps === opt.bps} onClick={() => setSlippageBps(opt.bps)}>
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="veil-hint">If it drops further before the swap goes through, nothing is swapped.</p>
            </dd>
          </div>
        )}
      </dl>

      {stopped && (
        <p id="swap-error" role="alert" className="veil-error">
          {stopped}
          {open && came?.silent && (
            <>
              {' '}
              <button type="button" className="veil-inline" onClick={() => { amountRef.current?.focus(); askAgain() }}>
                Try again
              </button>
            </>
          )}
        </p>
      )}

      <div className="veil-form__go">
        <button type="submit" className="btn-gold" disabled={!ready}>
          Review swap
        </button>
      </div>
    </form>
  )

  const check = reviewed && (
    <Stage
      is="check"
      title="Check it. You get about"
      amount={about(reviewed.gets)}
      unit={reviewed.to.code}
      go={
        <>
          <button type="button" className="btn-gold" onClick={handleSwap} disabled={reviewed.veilFee === undefined}>
            Swap with your passkey
          </button>
          <button type="button" className="btn-ghost" onClick={() => setStep('form')}>
            Change it
          </button>
        </>
      }
    >
      {unused && <p role="status" className="veil-text">Your passkey was not used, so nothing was sent.</p>}
      <dl className="veil-rows">
        <Row label="You pay">{said(reviewed.pays, reviewed.from.code)}</Row>
        <Row label="Never less than">{said(reviewed.least, reviewed.to.code)}</Row>
        <Row label="Price">
          {rateSaid(reviewed.pays, reviewed.gets, reviewed.from.code, reviewed.to.code)}
          {reviewed.loss && <span className="veil-form__aside ml-auto max-w-60 sm:max-w-80">{besideMarket(reviewed.loss)}</span>}
        </Row>
        {issuerRow(reviewed.from)}
        {issuerRow(reviewed.to)}
        <Row label="Swapped on">{reviewed.quote ? reviewed.quote.protocols.join(', ') : `Stellar’s own exchange${reviewed.note ? `. ${reviewed.note}` : ''}`}</Row>
        {reviewed.quote && <Row label="Lost to the price gap">{lostTo(reviewed.quote)}</Row>}
        <Row label="Network fee">{networkFee(!!reviewed.quote, steps(reviewed.first, !!reviewed.veilFee))}</Row>
        {reviewed.veilFee !== null && (
          <Row label="Veil’s fee">{reviewed.veilFee ? `${reviewed.veilFee.amount} ${reviewed.veilFee.assetCode}` : <Pending />}</Row>
        )}
      </dl>
      <p className="veil-text">
        The fees come on top, in XLM. If the price drops more than {slippageBps / 100}% before the swap goes through, only the network fee is spent.
        {reviewed.first && ` Stellar keeps 0.5 XLM aside until you remove ${reviewed.to.code} under Assets.`}
      </p>
    </Stage>
  )

  /** The swap that the steps after the form are about. */
  const swap = reviewed ?? left
  /** What is being swapped, in a sentence's worth of words. */
  const deal = swap && `${said(swap.pays, swap.from.code)} for ${reviewed ? `about ${said(reviewed.gets, reviewed.to.code)}` : swap.to.code}`

  const passkey = (
    <Stage is="wait" title="Waiting for your passkey">
      <p className="veil-text">{deal}. Approve it, and Veil makes the swap.</p>
    </Stage>
  )

  const sending = (
    <Stage is="wait" title="Swapping">
      <p role="status" className="veil-text">{deal}. {txHash ? 'Waiting for Stellar to confirm it.' : 'Veil is making the swap.'}</p>
      {txHash && <p><TxLink hash={txHash} /></p>}
    </Stage>
  )

  const toHome = (label: string) => (
    <button type="button" className="btn-gold" onClick={() => router.push('/dashboard')}>
      {label}
    </button>
  )

  const unread = reviewed
    ? `Veil could not read just now how much you got. It is about ${said(reviewed.gets, reviewed.to.code)}, and never less than ${said(reviewed.least, reviewed.to.code)}.`
    : `You swapped ${deal}. Veil could not read just now how much you got.`
  const done = swap && (
    <Stage
      is="done"
      title={receipt === null ? 'It went through' : 'You got'}
      amount={receipt ? formatTxAmount(formatUnits(receipt.got)) : undefined}
      unit={swap.to.code}
      go={
        <>
          {toHome('Done')}
          <button type="button" className="btn-ghost" onClick={swapAgain}>
            Swap again
          </button>
        </>
      }
    >
      {receipt === undefined && <p className="veil-form__said"><Pending width="4em" /></p>}
      <p role="status" className={receipt === null ? 'veil-text' : 'sr-only'}>
        {receipt === undefined ? 'It went through. Reading what you got.' : receipt ? said(receipt.got, swap.to.code) : unread}
      </p>
      <dl className="veil-rows">
        <Row label="You paid">{said(swap.pays, swap.from.code)}</Row>
        {/* What came back is on the ledger. */}
        {receipt !== null && (
          <>
            <Row label="Price">{receipt ? rateSaid(swap.pays, receipt.got, swap.from.code, swap.to.code, 'was') : <Pending width="9em" />}</Row>
            <Row label="Network fee">{!receipt ? <Pending /> : receipt.networkFee === null ? 'on the ledger' : said(receipt.networkFee, 'XLM')}</Row>
          </>
        )}
        {receipt && receipt.veilFee > 0n && <Row label="Veil’s fee">{said(receipt.veilFee, 'XLM')}</Row>}
      </dl>
      {txHash && <p><TxLink hash={txHash} /></p>}
    </Stage>
  )

  const unconfirmed = (
    <Stage is="check" title="Sent, not confirmed yet" go={toHome('Go to Home')}>
      <p role="status" className="veil-text">
        {deal}. Stellar has not said yet whether your swap went through. Do not swap again until it has. Veil keeps asking while this page is open, and shows the answer here. With a connection, that takes about two minutes at most.
      </p>
      {txHash && <p><TxLink hash={txHash} /></p>}
    </Stage>
  )

  const failed = failure && (
    <Stage
      is="failed"
      title={failure.title}
      go={
        failure.go === 'home' ? toHome('Go to Home') : (
          <button type="button" className="btn-gold" onClick={tryAgain}>
            {failure.go === 'again' ? 'Try again' : 'Back to the form'}
          </button>
        )
      }
    >
      <p className="veil-text">{failure.words}</p>
    </Stage>
  )

  // After the form, the page is about the swap that was made and not about what is picked.
  const picked = { from: paid, to }
  const shown = step === 'form' ? picked : swap ?? picked
  /** The two coins with their issuers. Of a swap that was kept in words, only the codes are known. */
  const pair = step === 'form' ? picked : reviewed
  const beside = (
    <>
      {pair && <PairPrice from={toSwapAsset(pair.from)} to={toSwapAsset(pair.to)} />}
      {(account === 'unread' ? step !== 'form' : account === 'reading' || sourceBalances.length > 0) && (
        <div ref={haveRef} tabIndex={-1}>
          {account === 'unread' ? (
            <Unread
              again={() => {
                haveRef.current?.focus()
                if (step === 'done' && !receipt) setLooks(looks + 1)
                else void readAccount()
              }}
            />
          ) : (
            <YouHave
              title={step === 'done' ? 'What you have now' : 'What you have'}
              reading={account === 'reading' || (step === 'done' && receipt === undefined)}
              coins={sourceBalances.map((b) => ({
                key: assetKey(b),
                code: b.code,
                issuer: b.issuer ?? null,
                balance: b.balance,
                shut: shut(b),
              }))}
              picked={step === 'form' && from ? assetKey(from) : null}
              onPick={step === 'form' ? (key) => { payWith(key); amountRef.current?.focus() } : undefined}
            />
          )}
        </div>
      )}
    </>
  )

  return (
    <Frame step={step} title={title(shown.from.code, shown.to.code)} side={beside}>
      {{ form, confirm: check, passkey, sending, done, unconfirmed, error: failed }[step]}
    </Frame>
  )
}

/** What the size of a swap costs in price. The router gives it in percent. */
const lostTo = ({ priceImpact }: SwapQuote) => (priceImpact < 0.005 ? 'under 0.01%' : `${priceImpact.toFixed(2)}%`)
