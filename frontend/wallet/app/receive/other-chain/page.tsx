'use client'

/**
 * Receive USDC from another chain, on testnet (docs/CCTP_DEPOSIT.md).
 *
 * The person's own EVM wallet, such as MetaMask, burns USDC on the chain they
 * pick through Circle's CCTP, aimed at this wallet. Circle attests the burn,
 * and Veil delivers it on Stellar and pays the fee, so no XLM is needed. A
 * burn made elsewhere, or one still waiting when the page was closed, can be
 * pasted in and delivered.
 *
 * On screen it is the transfer, as one form, beside the stops the USDC makes on
 * its way in, which follow the transfer (components/defi/BridgeRoute.tsx).
 */

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'
import { ArrowUpRight, Check, ChevronDown, Link2 } from 'lucide-react'

import { BridgeRoute, type BridgeStage } from '@/components/defi/BridgeRoute'
import { ChainMark } from '@/components/defi/ChainMark'
import { ChainPicker } from '@/components/defi/ChainPicker'
import { Shout } from '@/components/defi/Shout'
import { Pending, TokenIcon } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { USDC_TESTNET_ISSUER } from '@/lib/assets'
import {
  BASE_SEPOLIA,
  SOURCE_CHAINS,
  STELLAR_UNITS_PER_CCTP_UNIT,
  fastMaxFee,
  formatStellarUsdc,
  parseUsdc,
  type SourceChain,
} from '@/lib/cctp'
import {
  connectEvm,
  depositRecipient,
  evmErrorMessage,
  fetchDeliveryInfo,
  injectedEvm,
  sendDeposit,
  switchToChain,
  usdcOnSource,
  waitForDelivery,
  type Delivered,
  type DeliveryInfo,
  type Recipient,
} from '@/lib/cctpDeposit'
import { getNetwork } from '@/lib/network'
import { forgetUnfinished, isEvmHash, unfinishedTransfers } from '@/lib/unfinishedTransfers'
import { walletLocal, walletSession } from '@/lib/walletStorage'

type Phase = 'idle' | 'approving' | 'burning' | 'attesting' | 'delivered'
/**
 * How a transfer is being brought in: sent from here, picked up where an
 * earlier visit left it, or pasted. Its progress, errors and result show in
 * the card it started in, next to the button pressed.
 */
type Flow = 'send' | 'finish' | 'paste'
/** A transfer that left `chain` in the transaction `hash`. */
type Transfer = { chain: SourceChain; hash: string }

const ORDER: Record<Phase, number> = { idle: -1, approving: 0, burning: 1, attesting: 2, delivered: 3 }
/** Where the way in shows the transfer at each phase. */
const STAGE: Record<Phase, BridgeStage> = {
  idle: 'rest',
  approving: 'leaving',
  burning: 'leaving',
  attesting: 'crossing',
  delivered: 'arrived',
}
const short = (text: string) => `${text.slice(0, 6)}…${text.slice(-6)}`
/** A Stellar address as the sidebar writes it, so the two can be matched. */
const shortStellar = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`
/** CCTP's 6-decimal USDC units as text. */
const usdc = (units: bigint) => formatStellarUsdc(units * STELLAR_UNITS_PER_CCTP_UNIT)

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

/** This wallet's transfers that have not arrived yet. */
function stillCrossing(wallet: string): Transfer[] {
  return unfinishedTransfers(wallet).flatMap(({ domain, hash }) => {
    const chain = SOURCE_CHAINS.find((c) => c.domain === domain)
    return chain ? [{ chain, hash }] : []
  })
}

export default function OtherChainPage() {
  const router = useRouter()
  useInactivityLock()

  const network = getNetwork()
  const isTestnet = network.name === 'testnet'

  const [chain, setChain] = useState<SourceChain>(BASE_SEPOLIA)
  const [picking, setPicking] = useState(false)
  const [recipient, setRecipient] = useState<Recipient | null>(null)
  const [info, setInfo] = useState<DeliveryInfo | null | undefined>(undefined)
  // null until the browser has been asked.
  const [hasEvm, setHasEvm] = useState<boolean | null>(null)
  const [evmAccount, setEvmAccount] = useState<string | null>(null)
  // undefined while it is being read, null if it could not be.
  const [evmUsdc, setEvmUsdc] = useState<bigint | null | undefined>(undefined)
  const [amountText, setAmountText] = useState('1')
  const [fast, setFast] = useState(true)
  const [pasted, setPasted] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  // The transfer the progress is about. Its chain need not be the ticket's.
  const [moving, setMoving] = useState<Transfer | null>(null)
  const [waiting, setWaiting] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const stop = useRef<AbortController | null>(null)
  const [result, setResult] = useState<Delivered | null>(null)
  const [unfinished, setUnfinished] = useState<Transfer[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [flow, setFlow] = useState<Flow | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const wallet = walletAddress()
    if (!wallet) { router.replace('/lock'); return }
    if (!isTestnet) return
    setHasEvm(injectedEvm() !== null)
    setUnfinished(stillCrossing(wallet))
    void fetchDeliveryInfo().then(setInfo)
    void depositRecipient({
      spending: spendingAccount(),
      wallet,
      horizonUrl: network.horizonUrl,
      usdcIssuer: USDC_TESTNET_ISSUER,
    }).then(setRecipient)
  }, [router, isTestnet, network.horizonUrl])

  const feeBps = info?.sources.find((s) => s.domain === chain.domain)?.fastFeeBps ?? null
  const useFast = chain.fast && fast && feeBps !== null
  const amount = parseUsdc(amountText)
  const delivering = info !== null && info !== undefined
  // Circle's fee is quoted by the server; until it answers, Fast waits for it.
  const quoting = chain.fast && fast && info === undefined
  const circleFee = amount !== null && useFast ? fastMaxFee(amount, feeBps) : 0n
  const arrives = amount === null ? null : amount - circleFee
  const arrivesText = arrives !== null && arrives > 0n ? usdc(arrives) : '0'

  const clear = () => {
    setPhase('idle')
    setError(null)
    setResult(null)
    setWaiting(null)
    setMoving(null)
  }

  const run = async (owner: Flow, what: string, work: (wallet: string) => Promise<void>) => {
    const wallet = walletAddress()
    if (!wallet) { router.replace('/lock'); return }
    clear()
    setBusy(what)
    setFlow(owner)
    try {
      await work(wallet)
    } catch (e) {
      setPhase('idle')
      setError(evmErrorMessage(e))
    } finally {
      setBusy(null)
      setUnfinished(stillCrossing(wallet))
    }
  }

  /** Ask Veil to deliver a transfer. False if it is still crossing when the wait is stopped or has been long enough. */
  const deliver = async (wallet: string, transfer: Transfer) => {
    setMoving(transfer)
    setPhase('attesting')
    stop.current = new AbortController()
    setStopping(false)
    const done = await waitForDelivery(wallet, { domain: transfer.chain.domain, hash: transfer.hash }, setWaiting, {
      signal: stop.current.signal,
    })
    setResult(done)
    setPhase(done ? 'delivered' : 'idle')
    return done !== null
  }

  /** Deliver one that is remembered: if it is still crossing, its note under the ticket says so. */
  const bringIn = async (wallet: string, transfer: Transfer) => {
    if (!(await deliver(wallet, transfer))) clear()
  }

  const onStop = () => {
    stop.current?.abort()
    setStopping(true)
  }

  const onConnect = () =>
    run('send', 'connect', async () => {
      const provider = injectedEvm()
      if (!provider) throw new Error('No EVM wallet was found in this browser.')
      const account = await connectEvm(provider)
      await switchToChain(provider, chain)
      setEvmUsdc(undefined)
      setEvmAccount(account)
      setEvmUsdc(await usdcOnSource(provider, chain, account).catch(() => null))
    })

  /** Come from another chain. A connected EVM wallet is asked to move there too, and what it holds there is read. */
  const onPickChain = (next: SourceChain) => {
    setPicking(false)
    if (next.domain === chain.domain) return
    setChain(next)
    // What the ticket said was about a transfer from the chain before.
    clear()
    if (!evmAccount) return
    void run('send', 'switch', async () => {
      const provider = injectedEvm()
      if (!provider) return
      setEvmUsdc(undefined)
      try {
        await switchToChain(provider, next)
      } catch (e) {
        setEvmUsdc(null)
        throw e
      }
      setEvmUsdc(await usdcOnSource(provider, next, evmAccount).catch(() => null))
    })
  }

  const onSend = () =>
    run('send', 'send', async (wallet) => {
      const provider = injectedEvm()
      if (!provider || !recipient) return
      if (amount === null) throw new Error('Type an amount of USDC, such as 1 or 2.5.')
      const from = await connectEvm(provider)
      await switchToChain(provider, chain)
      const held = await usdcOnSource(provider, chain, from)
      setEvmAccount(from)
      setEvmUsdc(held)
      if (held < amount) throw new Error(`Your EVM wallet holds ${usdc(held)} USDC on ${chain.name}, less than ${usdc(amount)}.`)

      const sent = await sendDeposit({
        provider,
        chain,
        from,
        wallet,
        recipient: recipient.address,
        amount,
        feeBps: useFast ? feeBps : null,
        onStep: (step, hash) => {
          setPhase(step)
          if (hash) setMoving({ chain, hash })
        },
      })
      void usdcOnSource(provider, chain, from).then(setEvmUsdc, () => setEvmUsdc(null))
      await bringIn(wallet, { chain, hash: sent })
    })

  const onFinish = (left: Transfer) => void run('finish', 'finish', (wallet) => bringIn(wallet, left))

  const onForget = ({ hash }: Transfer) => {
    const wallet = walletAddress()
    if (!wallet) return
    forgetUnfinished(wallet, hash)
    setUnfinished(stillCrossing(wallet))
    if (moving?.hash === hash) clear()
  }

  const onPaste = (event: FormEvent) => {
    event.preventDefault()
    return run('paste', 'paste', async (wallet) => {
      const hash = pasted.trim()
      if (!isEvmHash(hash)) throw new Error(`Paste a ${chain.name} transaction hash: 0x and 64 letters and digits.`)
      await deliver(wallet, { chain, hash })
    })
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

  const inFlight = phase === 'approving' || phase === 'burning' || phase === 'attesting'
  const steps = [
    'Allow Circle to take the USDC, in your EVM wallet',
    `Send it from ${(moving?.chain ?? chain).name}`,
    'Circle confirms it, and Veil delivers it on Stellar',
  ]
  // A transfer not sent from here just now left its chain already: only the last step is still to come.
  const firstStep = flow === 'send' ? 0 : 2

  /** Progress, error and result of the flow, shown where it started. */
  const status = (
    <div className="veil-progress" aria-live="polite">
      {inFlight && (
        <ol>
          {steps.map((step, i) => {
            if (i < firstStep) return null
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
      {!result && !error && waiting && (
        <p className="veil-small">
          {waiting}
          {!inFlight && ' Check the chain, or try again later.'}
        </p>
      )}
      {phase === 'attesting' && (
        <button type="button" className="veil-btn veil-btn--sm veil-btn--line" disabled={stopping} onClick={onStop}>
          {stopping ? 'Stopping…' : 'Stop waiting'}
        </button>
      )}

      {error && (
        <p className="veil-error" role="alert">
          {error}
        </p>
      )}

      {result && (
        <div className="veil-progress__result on-teal">
          <p role="status">
            {result.status === 'delivered'
              ? `Delivered ${result.amount} USDC to ${who(result.recipient)}. Veil paid the Stellar fee of ${result.feeXlm} XLM.`
              : `This transfer was already delivered: ${result.amount} USDC to ${who(result.recipient)}.`}
          </p>
          {result.recipient === walletAddress() && (
            <p className="veil-small">
              Home shows it in your wallet address and offers to move it to your spending account, where Send, Swap and
              Pay can use it.
            </p>
          )}
          <p className="veil-progress__links">
            {ours(result.recipient) && (
              <Link href="/dashboard" className="veil-link">
                See it on Home
              </Link>
            )}
            {result.status === 'delivered' && (
              <a
                href={`https://stellar.expert/explorer/testnet/tx/${result.hash}`}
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

      {moving && (
        <p className="veil-small">
          {moving.chain.name} transaction <SourceLink {...moving} />
        </p>
      )}
    </div>
  )

  const locked = busy !== null

  // Circle's times are for its part (developers.circle.com, finality and block
  // confirmations); Veil's delivery on Stellar takes a few seconds more.
  const speeds = [
    { isFast: true, name: 'Fast', takes: 'Usually under a minute' },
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

  /** What can be done from here: send, connect a wallet first, or why neither. */
  const action =
    info === null ? (
      <p className="veil-form__part" role="status">
        This server does not deliver deposits from other chains, so nothing sent here would arrive.
      </p>
    ) : hasEvm === false ? (
      <div className="veil-form__part">
        <p>
          Sending starts in an EVM wallet, and this browser has none. Open Veil in a browser with MetaMask, or paste a
          transfer you have already made.
        </p>
        <button type="button" className="btn-gold" onClick={copyLink}>
          {copied ? <Check size={18} aria-hidden="true" /> : <Link2 size={18} aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy this page’s address'}
        </button>
      </div>
    ) : !evmAccount ? (
      <button type="button" className="btn-gold" disabled={locked || !delivering || !hasEvm} onClick={onConnect}>
        {busy === 'connect' ? 'Connecting…' : 'Connect your EVM wallet'}
      </button>
    ) : (
      <button
        type="button"
        className="btn-gold"
        disabled={locked || arrives === null || arrives <= 0n || !recipient || !delivering}
        onClick={onSend}
      >
        {busy === 'send'
          ? 'Sending…'
          : busy === 'switch'
            ? `Switching to ${chain.name}…`
            : `Send ${amount === null ? '' : `${usdc(amount)} `}USDC to Veil`}
      </button>
    )

  const form = (
    <section
      aria-labelledby="bridge-ticket"
      data-area="form"
      className="veil-form on-sand"
      data-long={Math.max(amountText.length, arrivesText.length) > 10 || undefined}
    >
      <h2 id="bridge-ticket" className="sr-only">
        Your transfer
      </h2>

      <div>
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
        ) : evmAccount ? (
          <div className="veil-crossing__held">
            <span className="veil-mono">{short(evmAccount)}</span>
            <span>
              {evmUsdc === undefined ? <Pending /> : evmUsdc === null ? 'Balance not read' : `${usdc(evmUsdc)} USDC`}
            </span>
            {evmUsdc ? (
              <button type="button" className="veil-inline" disabled={locked} onClick={() => setAmountText(usdc(evmUsdc))}>
                Max
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div>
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
          ) : (
            <>
              In your wallet address <b className="veil-mono">{shortStellar(recipient.address)}</b>. Home then offers to
              move it to your spending account.
            </>
          )}
        </p>
      </div>

      {chain.fast ? (
        <fieldset className="veil-options" disabled={locked}>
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

      <dl className="veil-rows">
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
          <dd>Test {chain.gas.symbol}, from your EVM wallet</dd>
        </div>
      </dl>

      {arrives !== null && arrives <= 0n && (
        <p className="veil-error">Circle&apos;s fee would take all of that. Send more, or choose Standard.</p>
      )}
      {/* One part of the form, so the empty live region under the button leaves no gap. */}
      <div>
        {action}
        <div aria-live="polite">
          {!locked &&
            unfinished.map((left) => (
              <div key={left.hash} className="veil-form__part mt-[22px]">
                <p>
                  Your transfer from {left.chain.name} has not arrived yet: <SourceLink {...left} />
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="veil-btn veil-btn--sm"
                    disabled={!delivering}
                    onClick={() => onFinish(left)}
                  >
                    Deliver it now
                  </button>
                  <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={() => onForget(left)}>
                    Forget it
                  </button>
                </div>
              </div>
            ))}
        </div>
      </div>
      {(flow === 'send' || flow === 'finish') && status}
    </section>
  )

  return (
    <div className="veil-feature">
      <div className="veil-crossing">
        <header data-area="words" className="veil-crossing__words">
          <Shout lines={['Bring in', 'USDC *']} thing="USDC" />
          <p className="veil-lead">From {chain.name} to this wallet. You need no XLM.</p>
          <ul className="veil-facts">
            <li>Circle moves it with CCTP</li>
            <li>Test USDC, which has no value</li>
          </ul>
        </header>

        {isTestnet ? (
          form
        ) : (
          <section aria-labelledby="bridge-mainnet" data-area="form" className="veil-form on-sand">
            <h2 id="bridge-mainnet" className="veil-h2">
              On testnet only for now
            </h2>
            <p className="veil-text">
              Deposits from other chains do not work on mainnet yet. Switch the wallet to testnet in Settings to try one
              with test money.
            </p>
            <Link href="/settings" className="btn-gold">
              Open Settings
            </Link>
          </section>
        )}

        <BridgeRoute
          stage={STAGE[phase]}
          from={phase !== 'idle' && moving ? moving.chain : chain}
          onPick={isTestnet ? choose : undefined}
          locked={locked}
        />
      </div>

      {isTestnet && (
        <section aria-labelledby="bridge-paste" className="veil-sentit">
          <div>
            <h2 id="bridge-paste" className="veil-h2">
              Already sent it?
            </h2>
            <p className="veil-text">
              Paste the {chain.name} transaction of a transfer to Stellar, made here or anywhere else, and Veil delivers it
              to the address it names.
            </p>
          </div>
          <form onSubmit={onPaste}>
            <button
              type="button"
              className="veil-btn veil-btn--line"
              aria-haspopup="dialog"
              aria-disabled={locked || undefined}
              onClick={choose}
            >
              <span className="sr-only">Sent from</span>
              {chainName}
            </button>
            <input
              aria-label={`${chain.name} transaction hash`}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="0x…"
              value={pasted}
              disabled={locked}
              onChange={(e) => setPasted(e.target.value)}
              className="input-field mono"
            />
            <button type="submit" className="veil-btn" disabled={locked || !pasted.trim() || !delivering}>
              {busy === 'paste' ? 'Delivering…' : 'Deliver it'}
            </button>
          </form>
          {flow === 'paste' && status}
        </section>
      )}

      {isTestnet && (
        <ChainPicker open={picking} current={chain} info={info} onPick={onPickChain} onClose={() => setPicking(false)} />
      )}
    </div>
  )
}
