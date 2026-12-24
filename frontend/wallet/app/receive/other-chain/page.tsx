'use client'

/**
 * Receive USDC from another chain (docs/CCTP_DEPOSIT.md): from nine test
 * chains on testnet, and on mainnet from those Veil's server has open.
 *
 * The person's own EVM wallet, such as MetaMask, burns USDC on the chain they
 * pick through Circle's CCTP, aimed at this wallet. Circle attests the burn,
 * and Veil delivers it on Stellar and pays the fee, so no XLM is needed. One
 * still waiting when the page was closed is listed, to be delivered later.
 *
 * A burn made elsewhere, on another phone or in another app, is found by
 * looking through the EVM account that sent it (lib/findTransfers.ts), and
 * those that have not arrived are brought in there and then
 * (lib/bringInFound.ts). Its transaction can be pasted in instead. Leaving the
 * page stops the look and every wait.
 *
 * Until the passkey has been used in this session, the page cannot know which
 * spending account is this wallet's. So Find and Deliver it now ask for it first,
 * and a pasted transfer does once Veil has said it is for a G address. Without it
 * the page goes on, and says what it could not look at.
 *
 * On mainnet the USDC is real: the amount is held to Veil's limits, Veil's
 * server is asked whether it delivers to this wallet, and the person checks
 * the transfer before their EVM wallet is asked to send it.
 *
 * It lands in the spending account (G…), which Send, Swap and Pay use, when the
 * server says the account can take it and this browser has a key for it that can
 * be had again (keepableSpendingAccount in lib/feePayer.ts). That is worked out
 * afresh on every Send. Otherwise it goes to the wallet's own address (C…), and
 * the page says what would have the next one land in the spending account. A
 * wallet made in the Android app spends what is in its own address from there
 * only: the check says so first, and nothing is sent to that address until the
 * person says, each time, that they can open it in the app.
 *
 * Either way the wallet has to be on Stellar with Veil's own settings. One that
 * is not there yet is set up first, at Veil's cost and once the person agrees,
 * as that links it to this website. One that Veil cannot sign for is never sent
 * to. Those questions, and the delivery of a transfer sent from here, carry the
 * wallet's passkey public key. A pasted one does not, as it may be for another
 * Veil wallet, unless the server says it is for this one's spending account. All
 * of it only at the web wallet's own address.
 *
 * A browser can have several EVM wallets (lib/evmWallets.ts). The person says
 * which, and every question goes to that one. While it waits for them, the page
 * says so and what to do, and they can stop. Stopping never takes back what the
 * wallet was asked. A transaction or a chain change left that way, by stopping
 * or by leaving the page, holds everything else back until it is answered there,
 * on every visit for as long as the tab lives.
 *
 * On screen it is the transfer, as one form, beside the stops the USDC makes on
 * its way in, which follow the transfer (components/defi/BridgeRoute.tsx). On
 * mainnet a transfer that has not arrived has a place of its own above the
 * form, and what becomes of it is said there. The server cannot know the
 * network, so it writes only a placeholder (components/defi/BridgeWait.tsx).
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'
import { ArrowUpRight, Check, ChevronDown, Link2 } from 'lucide-react'

import { BridgeRoute, type BridgeStage } from '@/components/defi/BridgeRoute'
import { BridgeWait } from '@/components/defi/BridgeWait'
import { ChainMark } from '@/components/defi/ChainMark'
import { ChainPicker } from '@/components/defi/ChainPicker'
import { EvmIcon, EvmPicker, EvmWait } from '@/components/defi/EvmWallets'
import { useWalletNetwork } from '@/components/defi/OnNetwork'
import { useDeliveryInfo } from '@/components/defi/OpenChains'
import { Shout } from '@/components/defi/Shout'
import { ShowAround } from '@/components/tour/ShowAround'
import { WholeAddress, useStepFocus } from '@/components/ui/Job'
import { Pending, TokenIcon } from '@/components/ui/primitives'
import { TestFeesNote } from '@/components/ui/TestFeesNote'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { USDC_MAINNET_ISSUER, USDC_TESTNET_ISSUER } from '@/lib/assets'
import { bringInFound, type Became } from '@/lib/bringInFound'
import {
  BASE_MAINNET,
  BASE_SEPOLIA,
  MAINNET_MAX_DEPOSIT,
  MAINNET_MIN_DEPOSIT,
  STELLAR_UNITS_PER_CCTP_UNIT,
  MADE_IN_ANDROID_APP,
  VEIL_WEB_ORIGIN,
  amountRefusal,
  bringsToMainnet,
  fastMaxFee,
  formatStellarUsdc,
  isAccountNeed,
  parseUsdc,
  sourceChains,
  type AccountNeed,
  type CctpNetwork,
  type SourceChain,
} from '@/lib/cctp'
import {
  DeliveryRefused,
  checkDeliveryRecipient,
  connectEvm,
  depositRecipient,
  mustBeAccount,
  offeredChains,
  pickAccount,
  sendDeposit,
  setUpWallet,
  switchToChain,
  usdcOnSource,
  usdcToShow,
  waitForDelivery,
  type Delivered,
  type Recipient,
} from '@/lib/cctpDeposit'
import {
  Stopped,
  evmErrorMessage,
  evmName,
  holdLeft,
  leftInWallet,
  tellLeft,
  watchEvm,
  watchEvmWallets,
  watchLeft,
  type Ask,
  type Eip1193,
  type EvmWallet,
} from '@/lib/evmWallets'
import { ensureFeePayer, keepableSpendingAccount, needsPasskeyForSpending } from '@/lib/feePayer'
import { findTransfers, type FoundBurn } from '@/lib/findTransfers'
import { useWalletSetup } from '@/hooks/useWalletSetup'
import { onlyMovedElsewhere } from '@/lib/depositKind'
import { getNetwork } from '@/lib/network'
import { APP_WALLET_DEPOSIT, WALLET_SETUP_LIMITATION_MESSAGE } from '@/lib/platformLimitation'
import { timeLabel } from '@/lib/timeLabel'
import { forgetUnfinished, isEvmHash, keepUnfinished, unfinishedTransfers } from '@/lib/unfinishedTransfers'
import { getWalletSetup } from '@/lib/walletDeployment'
import { walletLocal, walletSession } from '@/lib/walletStorage'

/** `asking`: the person, a Question about a transfer that has already left. */
type Phase = 'idle' | 'asking' | 'setting-up' | 'approving' | 'burning' | 'attesting' | 'delivered'
/** Whether Veil may set the wallet up, or may use the passkey to see whether `account`, which the transfer is for, is this wallet's. */
type Question = { about: 'set-up' } | { about: 'passkey'; account: string }
/**
 * How a transfer is being brought in: sent from here, picked up where an
 * earlier visit left it, found in the EVM account that sent it, or pasted. Its
 * progress, errors and result show in the card it started in, next to the
 * button pressed.
 */
type Flow = 'send' | 'finish' | 'find' | 'paste'
/** A transfer that left `chain` in the transaction `hash`. */
type Transfer = { chain: SourceChain; hash: string }
/** What a look through an EVM account's transfers has given so far. */
type Look = {
  account: string
  chain: SourceChain
  /** Still looking, so `burns` are to come. */
  looking: boolean
  /** How far back it has looked. */
  since: Date | null
  ended: 'all' | 'enough' | 'short' | 'stopped' | null
  burns: (FoundBurn & { became: Became })[]
  /** Whether it looked for those to the spending account too, which it cannot while it does not know the account. */
  spending: boolean
}
/** A transfer to send, as the ticket stood when Send was pressed. */
type Ticket = {
  /** The EVM wallet it is sent from. */
  evm: EvmWallet
  /** The account in it that pays, as the person was shown it. */
  account: string
  chain: SourceChain
  amount: bigint
  /** The Veil wallet that was open. */
  wallet: string
  recipient: Recipient
  feeBps: number | null
  /** The wallet is not on Stellar yet: Veil sets it up before anything is sent. */
  setUpFirst: boolean
  /** It goes to a wallet made in the Android app: nothing is sent until the person says they can open it there. */
  inApp: boolean
  /** It goes to the spending account of a wallet made in the Android app. */
  phoneToo: boolean
}

const ORDER: Record<Phase, number> = { idle: -1, asking: -1, 'setting-up': 0, approving: 1, burning: 2, attesting: 3, delivered: 4 }
/** Where the way in shows the transfer at each phase. */
const STAGE: Record<Phase, BridgeStage> = {
  idle: 'rest',
  asking: 'crossing',
  'setting-up': 'rest',
  approving: 'leaving',
  burning: 'leaving',
  attesting: 'crossing',
  delivered: 'arrived',
}
/** An address as an EVM wallet, and Veil's Android app, shorten it. */
const short = (text: string) => `${text.slice(0, 6)}…${text.slice(-6)}`
/** A Stellar address as the sidebar writes it, so the two can be matched. The word joiner keeps it on one line. */
const shortStellar = (address: string) => `${address.slice(0, 4)}…\u2060${address.slice(-4)}`
/** CCTP's 6-decimal USDC units as text. */
const usdc = (units: bigint) => formatStellarUsdc(units * STELLAR_UNITS_PER_CCTP_UNIT)
/** A moment, saying so when it is today: "today, 14:02", or "16 Dec, 14:02". */
const dayAndTime = (at: Date) => {
  const label = timeLabel(at.getTime())
  return at.toDateString() === new Date().toDateString() ? `today, ${label}` : label
}
/**
 * A transfer that Veil delivered on the test networks, from this page, for
 * somebody without an EVM wallet to look up: 1 USDC on 24 December 2026.
 */
const EXAMPLE = {
  left: '0x9b27e58f18af9768b4ad90fe6af7de37f6b8f5289dd6d15429115d75e9425dbd',
  arrived: '1869786a7ff95a4309cf8b3cebfdd997ad7899a92ee57c1117aedda01c89ac74',
}
const FAST_TAKES = 'Usually under a minute'
/** The one address mainnet deposits work at, as it is read. */
const MAIN_ADDRESS = VEIL_WEB_ORIGIN.replace('https://', '')
/** Where money in a wallet that this website cannot move it from can be spent, by the refusal that says so. */
type SpentIn = 'app' | 'nowhere'
const spentInstead = (code?: string): SpentIn | null =>
  code === 'android-wallet' ? 'app' : code === 'recipient-refused' ? 'nowhere' : null
/** Said before the passkey is asked for, and while it is. */
const PASSKEY_FIRST = 'asks for your passkey first, to know which spending account is yours.'
/** Why the spending account is not known here, and could not be looked for or told from somebody else's. */
const notKnown = () => (needsPasskeyForSpending() ? 'as your passkey was not used or Stellar did not answer' : 'as this browser does not have its key')
/** The error for an address whose money could not be moved again. */
const doNotSendTo = (address: string, why: string) =>
  new Error(`${why} Do not send money to ${shortStellar(address)}, from here or from anywhere else.`)
/** The same error, saying what became of the transfer it stopped. */
const andSo = (error: unknown, then: string) => new Error(`${evmErrorMessage(error)} ${then}`)
/** On mainnet a dropped connection is waited out like a busy server, rather than ending the wait. */
const patientFetch = (url: string, init?: RequestInit) => fetch(url, init).catch(() => new Response(null, { status: 503 }))

/** Said on the check of a transfer to the spending account. Which one the phone app uses cannot be read from here. */
const USED_HERE = 'You can use it here as soon as it arrives: Send, Swap and Pay spend from this account.'
const ON_PHONE = 'If Receive in the Veil app on your phone shows this same address, you can use it there too.'
/** What the spending account needs that turning USDC on in Assets would see to. */
const canTurnOn = (needs?: AccountNeed) => needs === 'usdc-off' || needs === 'no-account'

/** Why a transfer does not land in the spending account, and what would have the next one land there. */
function InsteadOfSpending({ needs }: { needs: AccountNeed }) {
  if (needs === 'usdc-full') return <>Your spending account takes USDC, but the limit set on it leaves no room for {usdc(MAINNET_MAX_DEPOSIT)} more.</>
  if (needs === 'usdc-blocked') {
    return <>Your spending account may not receive USDC now: Circle, which issues it, has not authorised it.</>
  }
  const assets = (
    <Link href="/assets" className="veil-inline">
      Assets
    </Link>
  )
  return needs === 'no-account' ? (
    <>
      Your spending account is not on Stellar yet. Send it about 2 XLM and turn USDC on in {assets}, and your next deposit
      lands there, ready to use here.
    </>
  ) : (
    <>
      Turn USDC on in {assets} (0.5 XLM is set aside for it), and your next deposit lands in your spending account, ready to
      use here.
    </>
  )
}

/** `provider`, which is asked nothing more once `gone`. */
const until = (gone: AbortSignal, provider: Eip1193): Eip1193 => ({
  request: async (question) => {
    if (gone.aborted) throw new Stopped(null)
    return provider.request(question)
  },
})

/** A transfer's own transaction, in its chain's explorer. */
function SourceLink({ chain, hash }: Transfer) {
  return (
    <a href={`${chain.explorer}/tx/${hash}`} target="_blank" rel="noreferrer" className="veil-inline veil-mono">
      {short(hash)}
    </a>
  )
}

/** The spending account (G…), found the way the Receive screen finds it. */
function spendingAccount(): string | null {
  const secret = walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
  if (secret) {
    try {
      return Keypair.fromSecret(secret).publicKey()
    } catch {
      // A malformed secret: fall back to the stored public key.
    }
  }
  return walletLocal.getItem('veil_signer_public_key')
}
const walletAddress = () => walletSession.getItem('invisible_wallet_address')
/** The EVM wallet chosen on this visit, by its own name for itself. */
const EVM_CHOICE = 'veil_evm_wallet'

/**
 * The wallet's passkey public key as hex. On mainnet Veil's server needs it to
 * tell that the wallet answers to this passkey, and to set it up if it is not
 * there yet. Older versions stored it as base64, which the lock screen reads too.
 */
function passkeyHex(): string | null {
  const stored = walletLocal.getItem('invisible_wallet_public_key')?.trim()
  if (!stored) return null
  if (/^[0-9a-fA-F]{130}$/.test(stored)) return stored
  try {
    const bytes = atob(stored.replace(/-/g, '+').replace(/_/g, '/'))
    if (bytes.length === 65) return Array.from(bytes, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
  } catch {
    // Neither: none is sent, as for a wallet without one.
  }
  return null
}

/** This wallet's transfers that have not arrived yet, also from a chain Veil has closed since. */
function stillCrossing(wallet: string, network: CctpNetwork): Transfer[] {
  const chains = sourceChains(network)
  return unfinishedTransfers(wallet).flatMap(({ domain, hash }) => {
    const chain = chains.find((c) => c.domain === domain)
    return chain ? [{ chain, hash }] : []
  })
}

export default function OtherChainPage() {
  return useWalletNetwork() === null ? <BridgeWait /> : <BringIn />
}

/** The page itself, once the browser has it: it may read the network and the address it is at as it renders. */
function BringIn() {
  const router = useRouter()
  useInactivityLock()

  const network = getNetwork()
  const onMainnet = network.name === 'mainnet'

  const [picked, setPicked] = useState<SourceChain>(onMainnet ? BASE_MAINNET : BASE_SEPOLIA)
  const [picking, setPicking] = useState(false)
  const [recipient, setRecipient] = useState<Recipient | null>(null)
  // The EVM wallets in this browser. null until it has been asked.
  const [evmWallets, setEvmWallets] = useState<EvmWallet[] | null>(null)
  const hasEvm = evmWallets && evmWallets.length > 0
  // On mainnet, whether this page is anywhere but at the web wallet's own address.
  const elsewhere = onMainnet && !bringsToMainnet(window.location.origin)
  // Asked once there is a wallet here to bring the USDC to.
  const { info, unreachable } = useDeliveryInfo(hasEvm === null || elsewhere ? null : network.name)
  // Of several, the one the person chose on this visit.
  const [choice, setChoice] = useState<string | null>(null)
  // What the picker of EVM wallets was opened for, while it is open.
  const [choosing, setChoosing] = useState<'connect' | 'find' | 'account' | null>(null)
  // The EVM wallet that is connected, and the account it shows Veil.
  const [evm, setEvm] = useState<{ wallet: EvmWallet; account: string } | null>(null)
  // undefined while it is being read, null if it could not be, 'elsewhere' while the wallet is on another chain.
  const [evmUsdc, setEvmUsdc] = useState<bigint | null | undefined | 'elsewhere'>(undefined)
  // Counts the times it was read, as only the last may be shown.
  const reads = useRef(0)
  // What the EVM wallet is waiting for the person to answer, and how to stop waiting for it.
  const [asking, setAsking] = useState<{ wallet: EvmWallet; ask: Ask } | null>(null)
  const stopAsking = useRef<AbortController | null>(null)
  // What was left in the EVM wallet, also on an earlier visit. Nothing else is asked for until it is answered there.
  const [inWallet, setInWallet] = useState(leftInWallet)
  const [amountText, setAmountText] = useState('1')
  const [fast, setFast] = useState(true)
  const [found, setFound] = useState<Look | null>(null)
  const [pasted, setPasted] = useState('')
  // Whether the way to paste a transaction is unfolded. null until the person says: then only where it is the way left.
  const [unfolded, setUnfolded] = useState<boolean | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  // Whether Veil had to set the wallet up on this run.
  const [settingUp, setSettingUp] = useState(false)
  // What the person is asked in the phase `asking`, and what to do with their answer.
  const [question, setQuestion] = useState<Question>({ about: 'set-up' })
  const answer = useRef<((yes: boolean) => void) | null>(null)
  // Whether the passkey is being asked for, to know the spending account.
  const [unlocking, setUnlocking] = useState(false)
  // What is sent to this wallet cannot be moved from this website: it was made
  // in the Android app, or has settings Veil cannot sign for. null otherwise.
  const [spentIn, setSpentIn] = useState<SpentIn | null>(null)
  // The transfer the progress is about. Its chain need not be the ticket's.
  const [moving, setMoving] = useState<Transfer | null>(null)
  const [waiting, setWaiting] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const stop = useRef<AbortController | null>(null)
  // Whether the page is still here: nothing is asked of Veil, or looked for, once it is not.
  const gone = useRef(new AbortController())
  const [result, setResult] = useState<Delivered | null>(null)
  const [unfinished, setUnfinished] = useState<Transfer[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [flow, setFlow] = useState<Flow | null>(null)
  const [error, setError] = useState<string | null>(null)
  // When Veil will try a delivery that failed again.
  const [retryAt, setRetryAt] = useState<Date | null>(null)
  const [copied, setCopied] = useState(false)
  // On mainnet, the transfer the person is checking before their EVM wallet is asked anything.
  const [confirming, setConfirming] = useState<Ticket | null>(null)
  // On testnet it is this page that looks whether the wallet's own address is a place this website can move money out of. On mainnet Veil's server does.
  const setup = useWalletSetup(network.name === 'testnet' && recipient?.kind === 'wallet' ? recipient.address : null)
  const stuckThere = recipient?.kind === 'wallet' && onlyMovedElsewhere(setup) !== null
  // Whether they can open that wallet in the Android app: null until they say. Asked afresh at every check.
  const [opensApp, setOpensApp] = useState<boolean | null>(null)
  const part = useStepFocus<HTMLElement>(confirming ? 'confirm' : 'form')
  const saying = useRef<HTMLDivElement>(null)
  // Counts the times a transfer went on to the place above the form, to take the keyboard there with it.
  const [putAbove, setPutAbove] = useState(0)
  const earlierPart = useStepFocus<HTMLElement>(String(putAbove))

  /** Work out where a deposit to `wallet` lands. On mainnet this is only what the form says: Veil's server is asked again on Send. */
  const readRecipient = useCallback(
    (wallet: string) =>
      depositRecipient({
        spending: network.name === 'mainnet' ? keepableSpendingAccount() : spendingAccount(),
        wallet,
        horizonUrl: network.horizonUrl,
        usdcIssuer: network.name === 'mainnet' ? USDC_MAINNET_ISSUER : USDC_TESTNET_ISSUER,
        network: network.name,
      }).then(setRecipient),
    [network.name, network.horizonUrl],
  )

  useEffect(() => {
    const wallet = walletAddress()
    if (!wallet) { router.replace('/lock'); return }
    setUnfinished(stillCrossing(wallet, network.name))
    void readRecipient(wallet)
    setChoice(walletSession.getItem(EVM_CHOICE))
    return watchEvmWallets(setEvmWallets)
  }, [router, network.name, readRecipient])

  useEffect(() => {
    const look = () => {
      setInWallet(leftInWallet())
      const wallet = walletAddress()
      // One confirmed late is listed, and one that then failed no longer is.
      if (wallet) setUnfinished(stillCrossing(wallet, network.name))
    }
    look()
    return watchLeft(look)
  }, [network.name])

  // What the EVM wallet is still asking when the page goes is left there, and nothing more is asked after it, of
  // the wallet or of Veil. A transfer on its way is in the list, for another visit.
  useEffect(() => {
    const here = new AbortController()
    gone.current = here
    return () => {
      here.abort()
      stopAsking.current?.abort()
      stop.current?.abort()
      answer.current?.(false)
    }
  }, [])

  // On mainnet, the chains Veil's server lists, and until it has answered only the one shown.
  const chains = !onMainnet ? sourceChains('testnet') : info ? offeredChains(info) : [picked]
  const chain = chains.find((c) => c.domain === picked.domain) ?? chains[0] ?? picked
  const feeBps = info?.sources.find((s) => s.domain === chain.domain)?.fastFeeBps ?? null
  const useFast = chain.fast && fast && feeBps !== null
  const amount = parseUsdc(amountText)
  // Mainnet's launch limits. Testnet has none.
  const limit = amount === null ? null : amountRefusal(amount, network.name)
  const delivering = info !== null && info !== undefined
  const isOpen = (from: SourceChain) => chains.some((c) => c.domain === from.domain)
  // Mainnet shows no form while Veil's server does not deliver there, nor at any other address.
  const closed = onMainnet && (elsewhere || info === null || chains.length === 0)
  // Circle's fee is quoted by the server; until it answers, Fast waits for it.
  const quoting = chain.fast && fast && info === undefined
  const circleFee = amount !== null && useFast ? fastMaxFee(amount, feeBps) : 0n
  const arrives = amount === null ? null : amount - circleFee
  const arrivesText = arrives !== null && arrives > 0n ? usdc(arrives) : '0'
  /** What Max fills in: all of it, but on mainnet no more than one transfer may carry. */
  const most = (held: bigint) => (onMainnet && held > MAINNET_MAX_DEPOSIT ? MAINNET_MAX_DEPOSIT : held)

  // The EVM wallet to connect, when it is known which: the only one, or the one chosen before.
  const named = evmWallets?.filter((w) => w.rdns !== null && w.rdns === choice) ?? []
  const evmChosen = evm?.wallet ?? (evmWallets?.length === 1 ? evmWallets[0] : named.length === 1 ? named[0] : null)

  /** Read what `account` holds on `from`, and show it unless it has been read again since. */
  const readBalance = useCallback(async (wallet: EvmWallet, from: SourceChain, account: string) => {
    reads.current += 1
    const read = reads.current
    setEvmUsdc(undefined)
    const held = await usdcToShow(wallet.provider, from, account)
    if (read === reads.current) setEvmUsdc(held)
  }, [])

  useEffect(() => {
    if (!evm) return
    const { wallet, account } = evm
    return watchEvm(wallet.provider, {
      onAccount: (now) => {
        setEvm(now ? { wallet, account: now } : null)
        if (now) void readBalance(wallet, chain, now)
      },
      onChain: () => void readBalance(wallet, chain, account),
    })
  }, [evm, chain, readBalance])

  /** Show `ticket` to be checked, or go back to the form. An answer given before is never kept. */
  const check = (ticket: Ticket | null) => {
    setConfirming(ticket)
    setOpensApp(null)
  }

  const clear = () => {
    setPhase('idle')
    setError(null)
    setResult(null)
    setWaiting(null)
    setMoving(null)
    setFound(null)
    check(null)
    setSettingUp(false)
    setRetryAt(null)
  }

  /** How the page follows what `wallet` asks the person, until it is stopped. */
  const attend = (wallet: EvmWallet) => {
    stopAsking.current = new AbortController()
    return { signal: stopAsking.current.signal, onAsk: (ask: Ask | null) => setAsking(ask && { wallet, ask }) }
  }

  /** `from` is the EVM wallet it asks, if any, to name it when it refuses. */
  const run = async (owner: Flow, what: string, work: (wallet: string) => Promise<void>, from?: EvmWallet) => {
    const wallet = walletAddress()
    if (!wallet) { router.replace('/lock'); return }
    clear()
    setBusy(what)
    setFlow(owner)
    try {
      await work(wallet)
    } catch (e) {
      setPhase('idle')
      // Stopped by the person: nothing went wrong.
      if (e instanceof Stopped) {
        if (from) holdLeft(from, e)
        return
      }
      setError(evmErrorMessage(e, from?.name))
      if (e instanceof DeliveryRefused && e.retryAt) setRetryAt(e.retryAt)
      // The spending account cannot take it as it is now, so another would land in the wallet address.
      if (e instanceof DeliveryRefused && isAccountNeed(e.code) && keepableSpendingAccount()) {
        setRecipient({ address: wallet, kind: 'wallet', needs: e.code })
      }
      const instead = owner === 'send' && e instanceof DeliveryRefused ? spentInstead(e.code) : null
      if (instead) setSpentIn(instead)
    } finally {
      setBusy(null)
      setUnfinished(stillCrossing(wallet, network.name))
    }
  }

  /**
   * How this wallet stands on Stellar mainnet, asked of Veil's server: 'ready'
   * when this website can sign for it, 'not-there' when it only has to be set up
   * first, and 'in-app' when it was made in the Android app. Throws when nothing
   * may be sent to it, or not from the chain `from`.
   */
  const standing = async (address: string, from?: SourceChain): Promise<'ready' | 'not-there' | 'in-app'> => {
    const verdict = await checkDeliveryRecipient(address, network.name, undefined, passkeyHex(), from?.domain)
    setSpentIn(verdict.ok || verdict.setup ? null : spentInstead(verdict.code ?? 'recipient-refused'))
    if (verdict.ok) return 'ready'
    if (verdict.setup) return 'not-there'
    if (verdict.code === 'android-wallet') return 'in-app'
    // The chain, or this browser: nothing is wrong with the address.
    if (verdict.code) throw new Error(verdict.reason)
    throw doNotSendTo(address, verdict.reason)
  }

  /**
   * Where a transfer from the chain `from` lands on mainnet, as Veil's server
   * sees it now, and how the wallet stands: the spending account when it can
   * take it, or else the wallet's own address, by `standing`.
   */
  const landing = async (wallet: string, from: SourceChain): Promise<Pick<Ticket, 'recipient' | 'setUpFirst' | 'inApp' | 'phoneToo'>> => {
    const spending = keepableSpendingAccount()
    let needs: AccountNeed | undefined
    if (spending) {
      const verdict = await checkDeliveryRecipient(spending, network.name, undefined, passkeyHex(), from.domain, wallet)
      if (verdict.ok || verdict.setup) {
        const phoneToo = verdict.ok && verdict.android === true
        setSpentIn(phoneToo ? 'app' : null)
        return { recipient: { address: spending, kind: 'spending' }, setUpFirst: !verdict.ok, inApp: false, phoneToo }
      }
      // Any other reason is the wallet's or the chain's, and is given again below.
      if (isAccountNeed(verdict.code)) needs = verdict.code
    }
    const now = await standing(wallet, from)
    return { recipient: { address: wallet, kind: 'wallet', needs }, setUpFirst: now === 'not-there', inApp: now === 'in-app', phoneToo: false }
  }

  /** Have Veil set this wallet up on Stellar, and see it there before anything goes to it. */
  const setUp = async (address: string) => {
    setSettingUp(true)
    setPhase('setting-up')
    try {
      await setUpWallet(address, passkeyHex() ?? '')
    } catch (e) {
      const instead = e instanceof DeliveryRefused ? spentInstead(e.code) : null
      if (instead) setSpentIn(instead)
      // It is there, with settings Veil cannot sign for.
      if (e instanceof DeliveryRefused && e.code === 'recipient-refused') throw doNotSendTo(address, e.message)
      throw e
    }
    const now = await standing(address)
    if (now === 'ready') return
    if (now === 'in-app') throw new Error(MADE_IN_ANDROID_APP)
    throw new Error('Veil set your wallet up, but cannot see it on Stellar yet. Try again in a few seconds.')
  }

  /** Ask the person something about a transfer that has left already. */
  const mayI = async (about: Question) => {
    if (gone.current.signal.aborted) return false
    setQuestion(about)
    setPhase('asking')
    const yes = await new Promise<boolean>((resolve) => {
      answer.current = resolve
    })
    answer.current = null
    return yes
  }

  /**
   * Have the passkey used, when the spending account is not known without it.
   * Whether it is known then. Phones open a passkey only on a tap, so this is
   * the first thing done on one.
   */
  const knowSpending = async (wallet: string) => {
    // Without a passkey that would bring it back, it is known only when it is here.
    if (!needsPasskeyForSpending()) return spendingAccount() !== null
    setUnlocking(true)
    try {
      // `passive`, though a tap started it: a passkey that is refused must not have another key made in its place.
      await ensureFeePayer(undefined, { passive: true })
    } catch {
      // As when it is refused.
    } finally {
      setUnlocking(false)
    }
    if (spendingAccount() === null) return false
    void readRecipient(wallet)
    return true
  }

  /**
   * Ask Veil to deliver a transfer. Null if it is still crossing when the wait
   * is stopped or has been long enough, or when the wallet it is for has to be
   * set up first and the person would rather not. `walletKey` is left out for
   * one pasted, as that may be for another Veil wallet. Once the server has said
   * that a transfer is for this wallet's spending account, it is asked again with
   * it, and with the passkey used first when that is how to tell. One that the
   * account cannot take now is kept, to be asked for again.
   */
  const deliver = async (wallet: string, transfer: Transfer, walletKey: string | null) => {
    setMoving(transfer)
    const wait = async (key: string | null) => {
      if (gone.current.signal.aborted) return null
      setPhase('attesting')
      stop.current = new AbortController()
      setStopping(false)
      return waitForDelivery(wallet, { domain: transfer.chain.domain, hash: transfer.hash }, setWaiting, {
        signal: stop.current.signal,
        network: network.name,
        walletKey: key,
        fetchImpl: onMainnet ? patientFetch : undefined,
      })
    }
    const refused = async (e: unknown, key: string | null): Promise<Delivered | null> => {
      if (!(e instanceof DeliveryRefused) || !e.recipient) throw e
      const account = e.recipient
      // A pasted one. The passkey was asked for already for any other.
      if (!key && account.startsWith('G') && e.code === 'recipient-refused' && needsPasskeyForSpending()) {
        setWaiting(null)
        if (await mayI({ about: 'passkey', account })) {
          setPhase('idle')
          await knowSpending(wallet)
        }
        if (gone.current.signal.aborted) return null
      }
      const toSpending = account === spendingAccount()
      if (toSpending && isAccountNeed(e.code)) keepUnfinished(wallet, { domain: transfer.chain.domain, hash: transfer.hash })
      if (e.code !== 'recipient-refused') throw e
      if (account !== wallet && !toSpending) {
        const whose = `The transfer is for ${shortStellar(account)}.`
        const unknown = account.startsWith('G') && spendingAccount() === null
        throw andSo(e, unknown ? `${whose} Veil could not check whether that is your spending account, ${notKnown()}.` : whose)
      }
      if (toSpending && !key) {
        const own = passkeyHex()
        if (own) return wait(own).catch((again: unknown) => refused(again, own))
      }
      // For this wallet, which may only have to be set up.
      setWaiting(null)
      if ((await standing(wallet)) === 'not-there') {
        if (!(await mayI({ about: 'set-up' }))) return null
        await setUp(wallet).catch((why: unknown) => {
          throw andSo(why, 'Your transfer has not been delivered yet.')
        })
      }
      return wait(key)
    }
    const done = await wait(walletKey).catch((e: unknown) => refused(e, walletKey))
    setResult(done)
    setPhase(done ? 'delivered' : 'idle')
    return done
  }

  /**
   * Deliver one sent from here. If it does not arrive, its note says so: under
   * the ticket, or on mainnet above the form, where it can be asked for again.
   */
  const bringIn = async (wallet: string, transfer: Transfer) => {
    let arrived = false
    try {
      arrived = (await deliver(wallet, transfer, passkeyHex())) !== null
      if (!arrived) clear()
    } finally {
      if (onMainnet && !arrived) {
        setFlow('finish')
        setUnfinished(stillCrossing(wallet, network.name))
        setPutAbove((times) => times + 1)
      }
    }
  }

  const onStop = () => {
    stop.current?.abort()
    setStopping(true)
  }

  const connect = (wallet: EvmWallet) =>
    run('send', 'connect', async () => {
      const attention = attend(wallet)
      const account = await connectEvm(wallet.provider, attention)
      await switchToChain(wallet.provider, chain, attention)
      setEvm({ wallet, account })
      await readBalance(wallet, chain, account)
    }, wallet)

  const onConnect = () => {
    if (evmChosen) void connect(evmChosen)
    else setChoosing('connect')
  }

  const onChooseEvm = (wallet: EvmWallet) => {
    setChoosing(null)
    if (wallet.rdns) walletSession.setItem(EVM_CHOICE, wallet.rdns)
    setChoice(wallet.rdns)
    if (choosing === 'find' || choosing === 'account') void find(wallet, choosing === 'account' && wallet.provider === evm?.wallet.provider)
    else if (wallet.provider !== evm?.wallet.provider) void connect(wallet)
  }

  /** Come from another chain. A connected EVM wallet is asked to move there too, and what it holds there is read. */
  const onPickChain = (next: SourceChain) => {
    setPicking(false)
    if (next.domain === chain.domain) return
    setPicked(next)
    // What the ticket said was about a transfer from the chain before.
    clear()
    if (!evm) return
    const { wallet, account } = evm
    // Something waits there, so it is not asked to move. It is when a transfer is sent.
    if (inWallet) return void readBalance(wallet, next, account)
    void run('send', 'switch', async () => {
      setEvmUsdc(undefined)
      try {
        await switchToChain(wallet.provider, next, attend(wallet))
      } catch (e) {
        if (e instanceof Stopped) {
          setPicked(chain)
          // Not waited for, as the change left in the wallet has to be held at once.
          void readBalance(wallet, chain, account)
        } else setEvmUsdc(null)
        throw e
      }
      await readBalance(wallet, next, account)
    }, wallet)
  }

  /**
   * Approve and burn on the source chain, once the wallet it is for is there,
   * then wait for Veil to deliver it. `opensInApp` is the address the person has
   * said they can open in the Android app, if they were asked.
   */
  const burn = async (wallet: string, ticket: Ticket, opensInApp: string | null = null) => {
    const { evm, chain, amount, recipient } = ticket
    const { provider } = evm
    const stillMine = () => {
      // Veil's server refuses another wallet's own address by the passkey. Whose a spending account is, it cannot tell.
      if (!onMainnet || recipient.kind !== 'spending') return
      if (walletAddress() !== ticket.wallet || keepableSpendingAccount() !== recipient.address) {
        throw new Error('The wallet open here has changed since the check, so no USDC was sent. Press Send to check it again.')
      }
    }
    stillMine()
    const attention = attend(evm)
    const from = await connectEvm(provider, attention)
    if (from.toLowerCase() !== ticket.account.toLowerCase()) {
      // Show the one it gives now, to be checked.
      setEvm({ wallet: evm, account: from })
      void readBalance(evm, chain, from)
    }
    mustBeAccount(from, ticket.account)
    await switchToChain(provider, chain, attention)
    const held = await usdcOnSource(provider, chain, from)
    setEvm({ wallet: evm, account: from })
    reads.current += 1
    setEvmUsdc(held)
    if (held < amount) throw new Error(`Your EVM wallet holds ${usdc(held)} USDC on ${chain.name}, less than ${usdc(amount)}.`)
    if (ticket.setUpFirst) {
      await setUp(wallet).catch((why: unknown) => {
        throw andSo(why, `Nothing was sent from ${chain.name}.`)
      })
      setPhase('idle')
      // That took a while, and the EVM wallet may have been moved meanwhile.
      await switchToChain(provider, chain, attention)
    }

    const sent = await sendDeposit({
      provider,
      chain,
      from,
      wallet,
      recipient: recipient.address,
      amount,
      feeBps: ticket.feeBps,
      network: network.name,
      walletKey: passkeyHex(),
      opensInApp,
      stillMine,
      attention,
      onStep: setPhase,
      onSent: (hash) => setMoving({ chain, hash }),
      // Answered in the EVM wallet after the person stopped waiting here.
      onLeft: tellLeft,
    })
    void readBalance(evm, chain, from)
    await bringIn(wallet, { chain, hash: sent })
  }

  const onSend = () => {
    if (!evm) return
    const from = evm.wallet
    void run('send', onMainnet ? 'check' : 'send', async (wallet) => {
      if (!recipient) return
      if (amount === null) throw new Error('Type an amount of USDC, such as 1 or 2.5.')
      const ticket: Ticket = {
        evm: from,
        account: evm.account,
        chain,
        amount,
        wallet,
        recipient,
        feeBps: useFast ? feeBps : null,
        setUpFirst: false,
        inApp: false,
        phoneToo: false,
      }
      if (!onMainnet) {
        if (recipient.kind === 'wallet') {
          const now = await getWalletSetup(recipient.address)
          if (now === 'unknown') throw new Error('Stellar did not answer, so Veil could not check where this would land. Nothing was sent. Try again in a moment.')
          if (onlyMovedElsewhere(now)) throw new Error('This would land where this website cannot move it, so nothing was sent. Turn USDC on in Assets first, and it lands in your spending account.')
        }
        return burn(wallet, ticket)
      }

      // Real money: refuse what Veil would not deliver, then let the person check it, before the EVM wallet is asked.
      const refusal = amountRefusal(amount, network.name)
      if (refusal) throw new Error(refusal)
      const lands = await landing(wallet, chain)
      setRecipient(lands.recipient)
      check({ ...ticket, ...lands })
    }, from)
  }

  const onConfirm = () => {
    const ticket = confirming
    // The button is off until the yes, and sendDeposit refuses without one: this is a second lock.
    if (!ticket || (ticket.inApp && opensApp !== true)) return
    const opensInApp = opensApp === true ? ticket.recipient.address : null
    void run('send', 'send', (wallet) => burn(wallet, ticket, opensInApp), ticket.evm)
  }

  const onFinish = (left: Transfer) =>
    void run('finish', 'finish', async (wallet) => {
      setMoving(left)
      // Without it the transfer is delivered all the same: only the page cannot say whose account it is for.
      await knowSpending(wallet)
      await bringIn(wallet, left)
    })

  const onForget = ({ hash }: Transfer) => {
    const wallet = walletAddress()
    if (!wallet) return
    forgetUnfinished(wallet, hash)
    setUnfinished(stillCrossing(wallet, network.name))
    if (moving?.hash === hash) clear()
  }

  const onPaste = (event: FormEvent) => {
    event.preventDefault()
    return run('paste', 'paste', async (wallet) => {
      const hash = pasted.trim()
      if (!isEvmHash(hash)) throw new Error(`Paste a ${chain.name} transaction hash: 0x and 64 letters and digits.`)
      await deliver(wallet, { chain, hash }, null)
    })
  }

  /**
   * Look through the transfers of the account `evmWallet` gives, and bring in
   * those to this wallet that have not arrived. It is asked to connect and to be
   * on the chain, as for sending, and then only read. With `other` the person
   * first picks which of its accounts that is.
   */
  const find = (evmWallet: EvmWallet, other = false) =>
    run('find', 'find', async (wallet) => {
      const { signal: left } = gone.current
      const spending = await knowSpending(wallet)
      if (left.aborted) throw new Stopped(null)
      const attention = attend(evmWallet)
      if (other) await pickAccount(evmWallet.provider, attention)
      const account = await connectEvm(evmWallet.provider, attention)
      await switchToChain(evmWallet.provider, chain, attention)
      setEvm({ wallet: evmWallet, account })
      void readBalance(evmWallet, chain, account)

      const looking = new AbortController()
      stop.current = looking
      setStopping(false)
      setFound({ account, chain, looking: true, since: null, ended: null, burns: [], spending })
      const { burns, since, ended } = await findTransfers({
        provider: until(left, evmWallet.provider),
        chain,
        account,
        recipients: [wallet, spendingAccount()].filter((address): address is string => address !== null),
        network: network.name,
        signal: looking.signal,
        onBack: (back) => setFound((look) => look && { ...look, since: back }),
      }).catch((e: unknown) => {
        setFound(null)
        throw e
      })
      if (left.aborted) throw new Stopped(null)
      setFound({ account, chain, looking: false, since, ended, burns: burns.map((burn) => ({ ...burn, became: { is: 'asking' } })), spending })
      // With none found, the way with the transaction is the one left: it opens again if it was folded.
      if (burns.length === 0) return setUnfolded(null)

      setMoving({ chain, hash: burns[0].hash })
      let waited = false
      let arrived = false
      await bringInFound({
        wallet,
        domain: chain.domain,
        // One to the spending account is delivered only for the wallet it goes with.
        transfers: burns.map(({ hash, recipients }) => ({ hash, recipients, walletKey: recipients.every((to) => to === wallet) ? null : passkeyHex() })),
        network: network.name,
        gone: left,
        mayWait: !looking.signal.aborted,
        startWaiting: () => {
          waited = true
          stop.current = new AbortController()
          setStopping(false)
          setPhase('attesting')
          return stop.current.signal
        },
        setUp: async () => {
          setWaiting(null)
          if ((await standing(wallet)) !== 'not-there') return true
          if (!(await mayI({ about: 'set-up' }))) return false
          await setUp(wallet).catch((why: unknown) => {
            throw andSo(why, 'Your transfer has not been delivered yet.')
          })
          return true
        },
        onBecame: (hash, became) => {
          if (waited && (became.is === 'brought' || became.is === 'here')) arrived = true
          setFound((look) => look && { ...look, burns: look.burns.map((burn) => (burn.hash === hash ? { ...burn, became } : burn)) })
        },
        onWaiting: setWaiting,
      })
      setPhase(arrived ? 'delivered' : 'idle')
    }, evmWallet)

  const onFind = () => {
    if (evmChosen) void find(evmChosen)
    else setChoosing('find')
  }

  const onOtherAccount = () => {
    if (evmWallets && evmWallets.length > 1) setChoosing('account')
    else if (evmChosen) void find(evmChosen, true)
  }

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Without the clipboard, the address is still in the address bar.
    }
  }

  /** What an address is to this wallet, or null when it is somebody else's. */
  const ours = (address: string) =>
    address === spendingAccount() ? 'your spending account' : address === walletAddress() ? 'your wallet address' : null
  const who = (address: string) => ours(address) ?? short(address)

  const inFlight = phase === 'setting-up' || phase === 'approving' || phase === 'burning' || phase === 'attesting'
  const steps = [
    'Veil sets your wallet up on Stellar',
    'Allow Circle to take the USDC, in your EVM wallet',
    `Send it from ${(moving?.chain ?? chain).name}`,
    'Circle confirms it, and Veil delivers it on Stellar',
  ]
  // A transfer not sent from here just now left its chain already: only the last step is still to come.
  const firstStep = flow === 'send' ? 1 : 3

  const locked = busy !== null
  // A transfer the ticket is about, while it is on its way and once it is here: what it says takes the place of the
  // speeds and the fees, so that all of it fits where the person is looking.
  const inTicket = flow === 'send' || (flow === 'finish' && !onMainnet)
  const underWay = inTicket && (busy === 'send' || busy === 'finish')
  const done = inTicket && !locked && result !== null
  // On mainnet, one left from before is finished in a place of its own above the form.
  const finishing = onMainnet && flow === 'finish' ? moving : null
  const stillListed = finishing !== null && unfinished.some((left) => left.hash === finishing.hash)

  // Said by the server, or found before the transfer was sent if it could not read the wallet again.
  const arrivedInApp = result !== null && result.recipient === walletAddress() && (result.android === true || spentIn === 'app')

  /** The spending account's address, if it is where the transfer arrived on mainnet. */
  const arrivedToSpend = onMainnet && result && result.recipient === spendingAccount() ? result.recipient : null

  /** Progress, error and result of the flow, shown where it started. */
  const status = (
    <div ref={saying} className="veil-progress" aria-live="polite">
      {inFlight && (
        <ol>
          {steps.map((step, i) => {
            if (i === 0 ? !settingUp : i < firstStep) return null
            const state = ORDER[phase] > i ? 'done' : ORDER[phase] === i ? 'now' : 'later'
            return (
              <li key={step} data-state={state}>
                <span className={state === 'now' ? 'spinner' : 'veil-progress__dot'} aria-hidden="true">
                  {state === 'done' ? <Check size={13} strokeWidth={3} /> : null}
                </span>
                <span>
                  {step}
                  {state === 'done' ? ': done' : state === 'now' ? '…' : ''}
                </span>
              </li>
            )
          })}
        </ol>
      )}
      {/* Before the EVM wallet is asked anything, both sides are read. */}
      {underWay && phase === 'idle' && !asking && !unlocking && (
        <p className="veil-small">Checking your wallet and {(moving?.chain ?? chain).name} first…</p>
      )}
      {asking && (
        <EvmWait key={asking.ask.what} wallet={asking.wallet} ask={asking.ask} onStop={() => stopAsking.current?.abort()} />
      )}
      {!result && !error && waiting && (flow !== 'find' || inFlight) && (
        <p className="veil-small">
          {waiting}
          {!inFlight && ' Check the chain, or try again later.'}
        </p>
      )}
      {unlocking && <p className="veil-small">Veil {PASSKEY_FIRST}</p>}
      {phase === 'asking' && question.about === 'passkey' && (
        <div className="veil-form__part">
          <p>
            This transfer is for {shortStellar(question.account)}. To see whether that is your spending account, Veil needs
            your passkey.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="veil-btn veil-btn--sm" onClick={() => answer.current?.(true)}>
              Use your passkey
            </button>
            <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={() => answer.current?.(false)}>
              Not now
            </button>
          </div>
        </div>
      )}
      {phase === 'asking' && question.about === 'set-up' && (
        <div className="veil-form__part">
          <p>
            Your wallet is not on Stellar yet. Veil sets it up before it delivers this, and pays for it. It can take
            half a minute.
          </p>
          <p role="note" className="veil-note">
            {WALLET_SETUP_LIMITATION_MESSAGE}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="veil-btn veil-btn--sm" onClick={() => answer.current?.(true)}>
              Set it up &amp; deliver
            </button>
            <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={() => answer.current?.(false)}>
              Not now
            </button>
          </div>
        </div>
      )}
      {phase === 'attesting' && (
        <button type="button" className="veil-btn veil-btn--sm veil-btn--line" disabled={stopping} onClick={onStop}>
          {stopping ? 'Stopping…' : 'Stop waiting'}
        </button>
      )}

      {error && (
        <p className="veil-error" role="alert">
          {error}
          {retryAt && (
            <>
              {' '}Veil can try it again from <time dateTime={retryAt.toISOString()}>{timeLabel(retryAt.getTime())}</time>.
              {flow === 'paste' && !unfinished.some((left) => left.hash === moving?.hash) && ' Paste it again then.'}
            </>
          )}
        </p>
      )}

      {/* What was found says on its own line what became of it. */}
      {result && flow !== 'find' && (
        <div className="veil-progress__result on-teal">
          <p role="status">
            {result.status === 'delivered'
              ? `Delivered ${result.amount} USDC to ${who(result.recipient)}. Veil paid the Stellar fee of ${result.feeXlm} XLM.`
              : `This transfer was already delivered: ${result.amount} USDC to ${who(result.recipient)}.`}
          </p>
          {result.status === 'delivered' && !onMainnet && <TestFeesNote />}
          {result.recipient === walletAddress() &&
            (arrivedInApp ? (
              <>
                <p>{APP_WALLET_DEPOSIT.arrived}</p>
                <p className="veil-small">{APP_WALLET_DEPOSIT.notListed}</p>
              </>
            ) : (
              <p className="veil-small">
                Home shows it in your wallet address and offers to move it to your spending account, where Send, Swap and
                Pay can use it.
              </p>
            ))}
          {arrivedToSpend && (
            <p className="veil-small">
              Send, Swap and Pay can use it now.
              {spentIn === 'app' && ` So can the Veil app on your phone, if Receive there shows ${shortStellar(arrivedToSpend)}.`}
            </p>
          )}
          <p className="veil-progress__links">
            {/* Home offers to move what it shows, which it cannot do for a wallet made in the app. */}
            {ours(result.recipient) && !arrivedInApp && (
              <Link href="/dashboard" className="veil-link">
                See it on Home
              </Link>
            )}
            {result.status === 'delivered' && (
              <a
                href={`https://stellar.expert/explorer/${onMainnet ? 'public' : 'testnet'}/tx/${result.hash}`}
                target="_blank"
                rel="noreferrer"
                className="veil-link"
              >
                The delivery on Stellar Expert <ArrowUpRight size={18} aria-hidden="true" />
              </a>
            )}
          </p>
        </div>
      )}

      {moving && !stillListed && flow !== 'find' && (
        <p className="veil-small">
          {moving.chain.name} transaction <SourceLink {...moving} />
        </p>
      )}
    </div>
  )

  /** A transfer that has not arrived, and what can be done about it. */
  const waitingFor = (left: Transfer) => (
    <>
      <p>
        Your transfer from {left.chain.name} has not arrived yet: <SourceLink {...left} />
      </p>
      {delivering && !isOpen(left.chain) && (
        <p>Veil is not delivering from {left.chain.name} right now. You can deliver it from here once it does.</p>
      )}
      {!(locked && finishing?.hash === left.hash) && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="veil-btn veil-btn--sm"
            disabled={locked || !delivering || !isOpen(left.chain)}
            onClick={() => onFinish(left)}
          >
            Deliver it now
          </button>
          <button
            type="button"
            className="veil-btn veil-btn--sm veil-btn--line"
            disabled={locked}
            onClick={() => onForget(left)}
          >
            Forget it
          </button>
        </div>
      )}
    </>
  )

  // Circle's times are for its part (developers.circle.com, finality and block
  // confirmations); Veil's delivery on Stellar takes a few seconds more.
  const speeds = [
    { isFast: true, name: 'Fast', takes: FAST_TAKES },
    { isFast: false, name: 'Standard', takes: chain.standard },
  ]
  // The buttons that open the picker stay focusable while locked: a disabled one would drop the focus it holds.
  const choose = () => {
    if (!locked) setPicking(true)
  }
  const chainName = (
    <>
      <ChainMark domain={chain.domain} size={20} /> {chain.name}
      <ChevronDown size={16} aria-hidden="true" />
    </>
  )

  // The EVM wallet may lock itself, or let go of Veil, in the middle of one.
  const sending = busy === 'send' || busy === 'check' || busy === 'switch'
  /** What can be done from here: send, connect a wallet first, or why neither. */
  const action =
    info === null ? (
      <p className="veil-form__part" role="status">
        This server does not deliver deposits from other chains, so nothing sent here would arrive.
      </p>
    ) : unreachable ? (
      <p className="veil-form__part" role="status">
        Veil could not reach its server, so nothing can be sent or delivered yet. It will ask again.
      </p>
    ) : hasEvm === false ? (
      <div className="veil-form__part">
        {onMainnet ? (
          <p>
            Sending starts in an EVM wallet, and this browser has none. Open Veil in a browser with MetaMask, or bring in
            a transfer you have already made, below.
          </p>
        ) : (
          <>
            <p>
              Sending starts in an EVM wallet, such as MetaMask, and this browser has none. Here is a transfer that Veil
              brought in on 24 December 2026, in about 10 seconds:
            </p>
            <p className="veil-progress__links">
              <a href={`${BASE_SEPOLIA.explorer}/tx/${EXAMPLE.left}`} target="_blank" rel="noreferrer" className="veil-link">
                1 USDC leaves Base Sepolia <ArrowUpRight size={18} aria-hidden="true" />
              </a>
              <a href={`https://stellar.expert/explorer/testnet/tx/${EXAMPLE.arrived}`} target="_blank" rel="noreferrer" className="veil-link">
                0.99987 USDC arrives on Stellar <ArrowUpRight size={18} aria-hidden="true" />
              </a>
            </p>
            <p>To send one yourself, open this page in a browser with MetaMask.</p>
          </>
        )}
        <button type="button" className="btn-gold" onClick={copyLink}>
          {copied ? <Check size={18} aria-hidden="true" /> : <Link2 size={18} aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy this page’s address'}
        </button>
      </div>
    ) : !evm && !sending ? (
      <button type="button" className="btn-gold" disabled={locked || inWallet !== null || !delivering || !hasEvm} onClick={onConnect}>
        {busy === 'connect' ? 'Connecting…' : `Connect ${evmName(evmChosen?.name)}`}
      </button>
    ) : done ? (
      <button type="button" className="btn-gold" onClick={clear}>
        Bring in more
      </button>
    ) : (
      <button
        type="button"
        className="btn-gold"
        disabled={locked || inWallet !== null || arrives === null || arrives <= 0n || !recipient || !delivering || limit !== null}
        onClick={onSend}
      >
        {busy === 'send'
          ? phase === 'setting-up'
            ? 'Setting up…'
            : 'Sending…'
          : busy === 'check'
            ? 'Checking…'
            : busy === 'switch'
              ? `Switching to ${chain.name}…`
              : `Send ${amount === null ? '' : `${usdc(amount)} `}USDC to Veil`}
      </button>
    )

  const form = (
    <section
      ref={part}
      aria-labelledby="bridge-ticket"
      className="veil-form on-sand"
      data-long={Math.max(amountText.length, arrivesText.length) > 9 || undefined}
    >
      <h2 id="bridge-ticket" className="sr-only">
        Your transfer
      </h2>

      <div data-tour="bridge-amount">
        <div className="veil-form__line">
          <label htmlFor="cctp-amount">
            You send<span className="sr-only">, in USDC</span>
          </label>
          <button
            type="button"
            className="veil-chip"
            aria-haspopup="dialog"
            aria-disabled={locked || undefined}
            onClick={choose}
          >
            <span className="sr-only">From</span>
            {chainName}
          </button>
        </div>
        <div className="veil-form__amount">
          <input
            id="cctp-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={amountText}
            disabled={locked}
            onChange={(e) => setAmountText(e.target.value)}
            className="veil-amount"
          />
          <span>USDC</span>
        </div>
        {amount === null && amountText.trim() !== '' ? (
          <p className="veil-error mt-3">Type an amount of USDC, such as 1 or 2.5.</p>
        ) : evm ? (
          <div className="veil-crossing__held">
            <span>
              <EvmIcon wallet={evm.wallet} size={20} />
              <span className="veil-mono">{short(evm.account)}</span>
            </span>
            <span>
              {evmUsdc === undefined ? (
                <Pending />
              ) : evmUsdc === null ? (
                'Balance not read'
              ) : evmUsdc === 'elsewhere' ? (
                'On another chain'
              ) : (
                `${usdc(evmUsdc)} USDC`
              )}
            </span>
            {typeof evmUsdc === 'bigint' && evmUsdc > 0n ? (
              <button
                type="button"
                className="veil-inline"
                disabled={locked}
                onClick={() => setAmountText(usdc(most(evmUsdc)))}
              >
                Max
              </button>
            ) : null}
          </div>
        ) : null}
        {limit && <p className="veil-error mt-3">{limit}</p>}
      </div>

      {!underWay && !done && (
        <>
          <div data-tour="bridge-receive">
            <div className="veil-form__line">
              <span>{useFast ? 'You receive at least' : 'You receive'}</span>
              <span>
                <TokenIcon code="XLM" size={20} /> Stellar
              </span>
            </div>
            <div className="veil-form__amount is-said">
              <output htmlFor="cctp-amount" className="veil-amount">
                {quoting ? <Pending /> : arrivesText}
              </output>
              <span>USDC</span>
            </div>
            <p className="veil-small">
              {!recipient ? (
                <Pending className="w-full" />
              ) : recipient.kind === 'spending' ? (
                <>
                  In your spending account <b className="veil-mono">{shortStellar(recipient.address)}</b>, ready to send, swap
                  and pay with.
                </>
              ) : stuckThere ? (
                <>
                  Nothing yet. It would land in your wallet address, and this website cannot move money out of that.{' '}
                  <Link href="/assets?add=USDC" className="veil-inline">Turn USDC on in Assets</Link> first, and it lands in your spending account.
                </>
              ) : (
                <>
                  In your wallet address <b className="veil-mono">{shortStellar(recipient.address)}</b>.
                  {spentIn === 'app'
                    ? ' You spend it from the Veil app on your Android phone.'
                    : spentIn === null && ' Home then offers to move it to your spending account.'}
                  {recipient.needs && (
                    <>
                      {' '}
                      <InsteadOfSpending needs={recipient.needs} />
                    </>
                  )}
                </>
              )}
            </p>
          </div>

          {chain.fast ? (
            <fieldset className="veil-options" data-tour="bridge-speed" disabled={locked}>
              <legend className="sr-only">How fast</legend>
              {speeds.map(({ isFast, name, takes }) => {
                // Circle may not be quoting Fast. Then only Standard is on offer.
                const off = isFast && info !== undefined && feeBps === null
                return (
                  <label key={name} className="veil-option">
                    <input
                      type="radio"
                      name="cctp-speed"
                      className="sr-only"
                      checked={(quoting || useFast) === isFast}
                      disabled={off}
                      onChange={() => setFast(isFast)}
                    />
                    <strong>{name}</strong>
                    <span>{off ? 'Not offered right now' : takes}</span>
                  </label>
                )
              })}
            </fieldset>
          ) : (
            // Circle offers one speed from here.
            <p className="veil-small">
              <strong className="text-fg">{chain.standard}.</strong> {chain.name} settles in seconds, so Circle takes no fee.
            </p>
          )}

          {chain.comeBack && !quoting && !useFast && (
            <p className="veil-small">
              This screen asks for 30 minutes. If it takes longer, come back here and press Deliver it now.
            </p>
          )}

          <dl className="veil-rows" data-tour="bridge-fees">
            <div>
              <dt>Circle&apos;s fee</dt>
              <dd>{quoting ? <Pending /> : useFast ? `Up to ${usdc(circleFee)} USDC` : 'None'}</dd>
            </div>
            <div>
              <dt>Stellar fee</dt>
              <dd>Paid by Veil</dd>
            </div>
            <div>
              <dt>Gas on {chain.name}</dt>
              <dd>{onMainnet ? chain.gas.symbol : `Test ${chain.gas.symbol}`}, from your EVM wallet</dd>
            </div>
          </dl>

          {arrives !== null && arrives <= 0n && (
            <p className="veil-error">Circle&apos;s fee would take all of that. Send more, or choose Standard.</p>
          )}
        </>
      )}
      {inTicket && status}
      {/* One part of the form, so the empty live region under the button leaves no gap. */}
      <div>
        {action}
        {evmChosen && evmWallets && evmWallets.length > 1 && !locked && !inWallet && (
          <button type="button" className="veil-inline veil-crossing__other" aria-haspopup="dialog" onClick={() => setChoosing('connect')}>
            Use another wallet
          </button>
        )}
        <div aria-live="polite">
          {inWallet && (
            <div className="veil-form__part mt-[22px]">
              <p>
                {inWallet.ask.kind === 'switch'
                  ? `Stopping here does not cancel the change of chain. It is still in ${evmName(inWallet.wallet.name)}: refuse it there.`
                  : inWallet.ask.kind === 'send'
                    ? `Stopping here does not cancel the transfer. It is still in ${evmName(inWallet.wallet.name)}: refuse it there. If you confirmed it, keep this page open, and Veil will list it here as not arrived.`
                    : `Stopping here does not cancel the approval. It is still in ${evmName(inWallet.wallet.name)}: refuse it there. If you confirmed it, no USDC has left. It only lets Circle take the USDC once you send it.`}
              </p>
              <p>You can send again once it is answered there. If nothing is waiting there, reload this page.</p>
            </div>
          )}
          {!onMainnet &&
            !locked &&
            unfinished.map((left) => (
              <div key={left.hash} className="veil-form__part mt-[22px]">
                {waitingFor(left)}
              </div>
            ))}
        </div>
      </div>
      {!onMainnet && !underWay && !done && (
        <p className="veil-small">
          Get test USDC from{' '}
          <a href="https://faucet.circle.com" target="_blank" rel="noreferrer" className="veil-inline">
            Circle’s faucet
          </a>
          {chain.gasFaucets && (
            <>
              , and test {chain.gas.symbol} from{' '}
              <a href={chain.gasFaucets} target="_blank" rel="noreferrer" className="veil-inline">
                one of these faucets
              </a>
            </>
          )}
          .
        </p>
      )}
    </section>
  )

  // What it has just said may stand outside the window, most of all on a phone: then the ticket is brought to the top.
  const news = `${underWay}${asking?.ask.what ?? ''}${phase}${error ?? ''}${result?.status ?? ''}`
  useEffect(() => {
    if (!inTicket || !saying.current) return
    const { top, bottom } = saying.current.getBoundingClientRect()
    if (bottom > top && (top < 0 || bottom > window.innerHeight)) part.current?.scrollIntoView?.({ block: 'start' })
  }, [news, inTicket, part])

  /** On mainnet, above the form: the transfers that have not arrived, and what came of the one just finished. */
  const earlier = (unfinished.length > 0 || finishing) && (
    <section ref={earlierPart} aria-labelledby="bridge-earlier" className="veil-form on-sand mb-5">
      <h2 id="bridge-earlier" className="veil-h3">
        {unfinished.length > 1 ? 'Your earlier transfers' : 'Your earlier transfer'}
      </h2>
      {finishing && !stillListed && status}
      {unfinished.map((left) => (
        <div key={left.hash} className="veil-form__part">
          {waitingFor(left)}
          {finishing?.hash === left.hash && status}
        </div>
      ))}
    </section>
  )

  // At most Circle's quoted fee is taken, so at least the rest arrives.
  const confirmFee =
    confirming && confirming.feeBps !== null ? fastMaxFee(confirming.amount, confirming.feeBps) : null

  // Whether that has a way to use it on this website after all.
  const offerAssets = canTurnOn(confirming?.recipient.needs)
  /** Before the transfer itself, when the wallet it is for was made in the Android app. */
  const inAppQuestion = confirming?.inApp && (
    <>
      <p role="note" className="veil-note">
        {APP_WALLET_DEPOSIT.notice}
      </p>
      {offerAssets && (
        <div className="veil-form__part">
          <p>{confirming.recipient.needs === 'no-account' ? APP_WALLET_DEPOSIT.fundFirst : APP_WALLET_DEPOSIT.turnOn}</p>
          <Link href="/assets" className="veil-btn veil-btn--sm justify-self-start">
            Open Assets
          </Link>
        </div>
      )}
      <fieldset className="min-w-0">
        <legend className="veil-label">
          {APP_WALLET_DEPOSIT.question}{' '}
          <b className="veil-crossing__same veil-mono">{short(confirming.recipient.address)}</b>
        </legend>
        <div className="veil-options">
          {[
            { can: true, name: 'Yes', means: 'It is the same' },
            { can: false, name: 'No', means: 'Or I am not sure' },
          ].map(({ can, name, means }) => (
            <label key={name} className="veil-option">
              <input
                type="radio"
                name="cctp-opens-app"
                className="sr-only"
                checked={opensApp === can}
                onChange={() => setOpensApp(can)}
              />
              <strong>{name}</strong>
              <span>{means}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div aria-live="polite" className="empty:hidden">
        {opensApp === true && <p className="veil-small">{APP_WALLET_DEPOSIT.yes}</p>}
        {opensApp === false && (
          <div className="vw-notice vw-notice--warn grid gap-3">
            {offerAssets ? (
              <p>{APP_WALLET_DEPOSIT.noButAssets}</p>
            ) : (
              <>
                <p>{APP_WALLET_DEPOSIT.no}</p>
                <p>{APP_WALLET_DEPOSIT.how.replace('{address}', MAIN_ADDRESS)}</p>
              </>
            )}
          </div>
        )}
      </div>
    </>
  )
  // Without the app there is nothing to send here, only the way out.
  const leaveIt = confirming?.inApp === true && opensApp === false
  const unanswered = confirming?.inApp === true && opensApp === null

  /** On mainnet, in the form's place: the whole transfer, to check before the EVM wallet is asked. */
  const confirmation = confirming && (
    <section ref={part} aria-labelledby="bridge-check" className="veil-form on-sand">
      <h2 id="bridge-check" className="veil-h2">
        {leaveIt ? 'Do not send it here' : 'Check it, then send'}
      </h2>
      {inAppQuestion}
      {!leaveIt && (
        <>
          <p className="veil-form__said">
            {usdc(confirming.amount)} <span>USDC</span>
          </p>
          <dl className="veil-rows">
            <div>
              <dt>From</dt>
              <dd>
                {confirming.chain.name}
                <span className="veil-form__aside veil-crossing__payer">
                  <EvmIcon wallet={confirming.evm} size={20} />
                  {confirming.evm.name ?? 'Your EVM wallet'} <span className="veil-mono">{short(confirming.account)}</span>
                </span>
              </dd>
            </div>
            <div>
              <dt>Speed</dt>
              <dd>
                {confirmFee === null ? 'Standard' : 'Fast'}
                <span className="veil-form__aside">{confirmFee === null ? confirming.chain.standard : FAST_TAKES}</span>
              </dd>
            </div>
            <div>
              <dt>Circle&apos;s fee</dt>
              <dd>{confirmFee === null ? 'None' : `Up to ${usdc(confirmFee)} USDC`}</dd>
            </div>
            <div>
              <dt>You receive</dt>
              <dd>
                {confirmFee === null
                  ? `${usdc(confirming.amount)} USDC`
                  : `At least ${usdc(confirming.amount - confirmFee)} USDC`}
              </dd>
            </div>
            <div>
              <dt>To</dt>
              <dd>
                <p className="mb-1">
                  {confirming.recipient.kind === 'spending' ? 'Your spending account' : 'Your wallet address'}
                </p>
                <WholeAddress value={confirming.recipient.address} />
              </dd>
            </div>
            {confirming.setUpFirst && (
              <div>
                <dt>Before that</dt>
                <dd>
                  Veil sets your wallet up
                  <span className="veil-form__aside">Veil pays for it</span>
                  <span className="veil-form__aside">It can take half a minute</span>
                </dd>
              </div>
            )}
          </dl>
          {confirming.recipient.kind === 'spending' && (
            <p className="veil-small">
              {USED_HERE}
              {confirming.phoneToo && ` ${ON_PHONE}`}
            </p>
          )}
          {/* Offered above, before the question, for a wallet made in the Android app. */}
          {confirming.recipient.needs && !(confirming.inApp && offerAssets) && (
            <p className="veil-small">
              <InsteadOfSpending needs={confirming.recipient.needs} />
            </p>
          )}
          {confirming.setUpFirst && (
            <p role="note" className="veil-note">
              {WALLET_SETUP_LIMITATION_MESSAGE}
            </p>
          )}
        </>
      )}
      <div className="veil-form__go">
        {!leaveIt && (
          <button type="button" className="btn-gold" disabled={unanswered} onClick={onConfirm}>
            Confirm &amp; send
          </button>
        )}
        <button type="button" className="btn-ghost" onClick={() => check(null)}>
          Back
        </button>
        {!leaveIt && (
          <p className="veil-hint">
            {unanswered
              ? 'First say, above, whether the app shows this address.'
              : `${confirming.setUpFirst ? 'Your EVM wallet asks you after that' : 'Your EVM wallet asks you next'}. Once it is sent, it cannot be undone.`}
          </p>
        )}
      </div>
    </section>
  )

  /** On mainnet, in the form's place while Veil's server does not deliver there. */
  const closedNotice = (
    <section aria-labelledby="bridge-closed" data-area="form" data-tour="bridge-closed" data-tour-instead="" className="veil-form on-sand">
      <h2 id="bridge-closed" className="veil-h2">
        Closed on mainnet
      </h2>
      <p className="veil-text" role="status">
        Veil is not bringing in USDC from other chains on mainnet right now, so nothing can be sent from here.
      </p>
      {unfinished.map((left) => (
        <p key={left.hash} className="veil-small">
          Your transfer from {left.chain.name} has not arrived yet: <SourceLink {...left} />
        </p>
      ))}
    </section>
  )

  /** On mainnet, in the form's place when this page is not at the web wallet's own address. */
  const elsewhereNotice = (
    <section aria-labelledby="bridge-elsewhere" data-area="form" data-tour="bridge-elsewhere" data-tour-instead="" className="veil-form on-sand">
      <h2 id="bridge-elsewhere" className="veil-h2">
        Open Veil at {MAIN_ADDRESS}
      </h2>
      <p className="veil-text">
        On mainnet, Veil brings in USDC from other chains only there, so nothing can be sent from here.
      </p>
      <a href={`${VEIL_WEB_ORIGIN}/receive/other-chain`} className="veil-link justify-self-start">
        Go to {MAIN_ADDRESS}
      </a>
      {unfinished.map((left) => (
        <p key={left.hash} className="veil-small">
          Your transfer from {left.chain.name} has not arrived yet: <SourceLink {...left} />. Paste it there to have it
          delivered.
        </p>
      ))}
    </section>
  )

  /** What became of one that was found, in a few words and, when there is more to say, a line under them. */
  const becameOf = ({ became }: Look['burns'][number]) => {
    if (became.is === 'asking') return { words: 'Checking…' }
    if (became.is === 'coming') {
      if (locked) return { words: became.setUp ? 'Waiting for Veil' : 'On its way' }
      return { words: 'Not here yet', more: 'This page keeps it, so you can deliver it later.' }
    }
    if (became.is === 'unchecked') return { words: 'Not checked', more: became.why }
    if (became.is === 'refused') {
      const again = became.retryAt && ` Veil can try it again from ${timeLabel(became.retryAt.getTime())}.`
      return { words: 'Not brought in', more: `${became.why}${again ?? ''}` }
    }
    const { delivered } = became
    const where = delivered.recipient === walletAddress() ? 'your wallet address' : 'your spending account'
    return delivered.status === 'delivered'
      ? { words: 'Brought in now', more: `${delivered.amount} USDC arrived in ${where}.`, stellar: delivered.hash }
      : { words: 'Here already', more: `${delivered.amount} USDC arrived in ${where}.` }
  }

  /** Where Veil looked: always said, as finding nothing means only that. */
  const looked = found && (
    <>
      <span className="veil-mono">{short(found.account)}</span> on {found.chain.name}
      {found.since && `, back to ${dayAndTime(found.since)}`}
    </>
  )
  const foundInApp = found?.burns.some(
    ({ became }) => (became.is === 'here' || became.is === 'brought') && became.delivered.recipient === walletAddress() && (became.delivered.android || spentIn === 'app'),
  )
  const foundHere = found?.burns.some(({ became }) => became.is === 'here' || became.is === 'brought')
  const foundNone = found !== null && !found.looking && found.since !== null && found.burns.length === 0
  /** What the look through the EVM account has given: one plain line for each transfer. */
  const foundList = found && (
    <div className="veil-found" aria-live="polite">
      {found.looking ? (
        <>
          <p className="veil-found__looking">
            <span className="spinner" aria-hidden="true" />
            <span>Looking through {looked}…</span>
          </p>
          <button type="button" className="veil-btn veil-btn--sm veil-btn--line" disabled={stopping} onClick={onStop}>
            {stopping ? 'Stopping…' : 'Stop looking'}
          </button>
        </>
      ) : (
        <>
          {found.burns.length === 0 ? (
            <h3 className="veil-h3">{!found.since ? 'Stopped before it had looked' : found.spending ? 'No transfer to this wallet found' : 'No transfer to your wallet address found'}</h3>
          ) : (
            <ul>
              {found.burns.map((burn) => {
                const { words, more, stellar } = becameOf(burn)
                return (
                  <li key={burn.hash} data-is={burn.became.is}>
                    <strong>{usdc(burn.amount)} USDC</strong>
                    <span className="veil-found__left">
                      <a href={`${found.chain.explorer}/tx/${burn.hash}`} target="_blank" rel="noreferrer" className="veil-inline">
                        Left {found.chain.name}
                      </a>
                      {burn.leftAt && ` ${dayAndTime(burn.leftAt)}`}
                    </span>
                    <span className="veil-found__became">
                      {(burn.became.is === 'here' || burn.became.is === 'brought') && <Check size={18} strokeWidth={2.5} aria-hidden="true" />}
                      {words}
                    </span>
                    {more && (
                      <span className="veil-found__more">
                        {more}
                        {stellar && (
                          <>
                            {' '}
                            <a
                              href={`https://stellar.expert/explorer/${onMainnet ? 'public' : 'testnet'}/tx/${stellar}`}
                              target="_blank"
                              rel="noreferrer"
                              className="veil-inline whitespace-nowrap"
                            >
                              See the delivery
                            </a>
                          </>
                        )}
                      </span>
                    )}
                    {burn.parts > 1 && (
                      <span className="veil-found__more">This transaction holds {burn.parts} transfers. Veil brings in one of them.</span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {/* Said once it is done: until then, what is under way stands right under the list. */}
          {!locked && found.since && (
            <p className="veil-small">
              Veil looked through {looked}.
              {found.ended === 'enough' && ` These are the ${found.burns.length} newest. An older one can be brought in with its transaction, below.`}
              {found.ended === 'short' && ' Veil could not look further back. If you sent it before then, use the transaction below.'}
            </p>
          )}
          {!locked && !found.spending && (
            <p className="veil-small">
              Veil did not look for transfers to your spending account, {notKnown()}.{' '}
              {needsPasskeyForSpending() ? (
                'Press Find my transfer to try again.'
              ) : (
                <>
                  <Link href="/recover" className="veil-inline">
                    Recover the wallet here
                  </Link>{' '}
                  to bring it back.
                </>
              )}
            </p>
          )}
          {!locked && foundNone && (
            <>
              <p className="veil-small">
                One sent through a bridge app may not show here. Bring it in with its transaction, below. If another of
                your accounts sent it, look through that one.
              </p>
              <button type="button" className="veil-btn veil-btn--sm veil-btn--line" disabled={inWallet !== null} onClick={onOtherAccount}>
                Use another account
              </button>
            </>
          )}
          {locked ? null : foundInApp ? (
            <p className="veil-small">
              {APP_WALLET_DEPOSIT.arrived} {APP_WALLET_DEPOSIT.notListed}
            </p>
          ) : (
            foundHere && (
              <Link href="/dashboard" className="veil-link">
                See it on Home
              </Link>
            )
          )}
        </>
      )}
    </div>
  )

  const pasting = busy === 'paste' || (unfolded ?? (hasEvm === false || foundNone))
  /** For a transfer that did not start on this page. Those that did finish by themselves, or are listed with the form. */
  const sentElsewhere = (
    <section aria-labelledby="bridge-find" data-tour="bridge-find" className="veil-sentit">
      <div>
        <h2 id="bridge-find" className="veil-h2">
          Sent it, but it isn’t here?
        </h2>
        <p className="veil-text">
          Transfers started here finish by themselves. This is for USDC sent to this wallet from another phone, browser or
          app, with Circle’s CCTP.
        </p>
      </div>
      <div className="veil-sentit__do" data-tour="bridge-look">
        {chains.length > 1 && (
          <p className="veil-sentit__from">
            <span aria-hidden="true">It left from</span>
            <button type="button" className="veil-chip" aria-haspopup="dialog" aria-disabled={locked || undefined} onClick={choose}>
              <span className="sr-only">It left from</span>
              {chainName}
            </button>
          </p>
        )}
        {hasEvm === false ? (
          <p className="veil-text">
            Veil finds it by itself where the EVM wallet that sent it is. This browser has none, so open this page there,
            or use the transaction.
          </p>
        ) : (
          <div className="veil-sentit__go">
            <button type="button" className="veil-btn" disabled={locked || inWallet !== null || !delivering || !hasEvm} onClick={onFind}>
              {busy === 'find' ? (found && !found.looking ? 'Bringing it in…' : 'Looking…') : 'Find my transfer'}
            </button>
            {flow !== 'find' && (
              <p className="veil-small">
                {inWallet ? (
                  `First answer what is waiting in ${evmName(inWallet.wallet.name)}.`
                ) : evm ? (
                  <>
                    Veil looks through <span className="veil-mono">{short(evm.account)}</span> on {chain.name}, and brings in
                    what has not arrived.
                  </>
                ) : (
                  `Connect the EVM wallet that sent it. Veil looks through its transfers on ${chain.name}, and brings in what has not arrived.`
                )}
                {!inWallet && needsPasskeyForSpending() && ` It ${PASSKEY_FIRST}`}
              </p>
            )}
          </div>
        )}
        {foundList}
        {flow === 'find' && status}

        <div className="veil-sentit__paste">
          <button
            type="button"
            className="veil-sentit__fold"
            aria-expanded={pasting}
            aria-controls="bridge-paste"
            onClick={() => setUnfolded(!pasting)}
          >
            I have the transaction instead
            <ChevronDown size={18} aria-hidden="true" />
          </button>
          <div id="bridge-paste" hidden={!pasting}>
            <ol>
              <li>Open Activity in MetaMask, or the list of transactions in the wallet that sent it.</li>
              <li>Open the transfer.</li>
              <li>
                Copy its Transaction ID. It starts with 0x, and is also called the transaction hash. If you do not see it,
                press View on block explorer and copy it there.
              </li>
            </ol>
            <form onSubmit={onPaste}>
              <input
                aria-label={`${chain.name} transaction hash`}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="0x…"
                value={pasted}
                disabled={locked}
                onChange={(e) => {
                  setPasted(e.target.value)
                  setUnfolded(true)
                }}
                className="input-field mono"
              />
              <button type="submit" className="veil-btn" disabled={locked || !pasted.trim() || !delivering}>
                {busy === 'paste' && phase !== 'asking' ? 'Bringing it in…' : 'Bring it in'}
              </button>
            </form>
            <p className="veil-small">
              {onMainnet
                ? `It has to be from ${chain.name}, of ${usdc(MAINNET_MIN_DEPOSIT)} USDC or more, and to this wallet, its spending account or another Veil wallet already set up on Stellar.`
                : `It has to be from ${chain.name}. Veil delivers it to the Stellar address it names.`}
            </p>
            {flow === 'paste' && status}
          </div>
        </div>
      </div>
    </section>
  )

  return (
    <div
      className="veil-feature"
      data-tour-hold={locked || confirming !== null || asking !== null || inWallet !== null ? '' : unfinished.length > 0 ? 'self' : undefined}
      data-tour-wait={hasEvm === null || (info === undefined && !elsewhere && !unreachable) || undefined}
    >
      <div className="veil-job">
        <header data-area="words">
          <Shout lines={['Bring in', 'USDC *']} thing="USDC" />
          {/* While nothing can be sent from here, nothing says how. */}
          {!closed && (
            <>
              <p className="veil-lead">From {chain.name} to this wallet. You need no XLM to receive it.</p>
              <ul className="veil-facts">
                <li>Circle moves it with CCTP</li>
                <li>
                  {onMainnet
                    ? `Real USDC, ${usdc(MAINNET_MIN_DEPOSIT)} to ${usdc(MAINNET_MAX_DEPOSIT)} at a time`
                    : 'Test USDC, which has no value'}
                </li>
              </ul>
            </>
          )}
          <ShowAround place="cross-chain" />
        </header>

        {elsewhere ? (
          elsewhereNotice
        ) : closed ? (
          closedNotice
        ) : (
          <div data-area="form">
            {onMainnet && <div aria-live="polite">{!confirming && earlier}</div>}
            {confirmation ?? form}
          </div>
        )}

        {!closed && (
          <BridgeRoute
            stage={phase === 'setting-up' && moving ? 'crossing' : STAGE[phase]}
            from={phase !== 'idle' && moving ? moving.chain : chain}
            onPick={choose}
            locked={locked}
          />
        )}
      </div>

      {!closed && sentElsewhere}

      {!closed && (
        <ChainPicker
          open={picking}
          chains={chains}
          current={chain}
          info={info}
          network={network.name}
          onPick={onPickChain}
          onClose={() => setPicking(false)}
        />
      )}
      {!closed && (
        <EvmPicker
          open={choosing !== null}
          wallets={evmWallets ?? []}
          current={evmChosen}
          onPick={onChooseEvm}
          onClose={() => setChoosing(null)}
        />
      )}
    </div>
  )
}
