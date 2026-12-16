'use client'

/**
 * Receive USDC from another chain, on testnet (docs/CCTP_DEPOSIT.md).
 *
 * The person's own EVM wallet, such as MetaMask, burns USDC on Base Sepolia
 * through Circle's CCTP, aimed at this wallet. Circle attests the burn, and
 * Veil delivers it on Stellar and pays the fee, so no XLM is needed. A burn
 * made elsewhere, or one still waiting when the page was closed, can be
 * pasted in and delivered.
 */

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'

import { Card, PageHeader, PrimaryAction, SectionLabel } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { USDC_TESTNET_ISSUER } from '@/lib/assets'
import { BASE_SEPOLIA, STELLAR_UNITS_PER_CCTP_UNIT, fastMaxFee, formatStellarUsdc, parseUsdc } from '@/lib/cctp'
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
import { walletLocal, walletSession } from '@/lib/walletStorage'

const quietButton =
  'px-4 py-2.5 rounded-pill text-[13px] border border-border-strong text-off-white hover:border-gold transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
const hint = 'text-[12px] leading-relaxed text-white/45'
const field =
  'w-full mt-3 bg-surface-md border border-border-strong rounded-[14px] px-4 py-3 text-off-white text-[14px] outline-none focus:border-gold'

type Phase = 'idle' | 'approving' | 'burning' | 'attesting' | 'delivered'
/** The card a flow started in. Its progress, errors and result show there, next to the button pressed. */
type Flow = 'send' | 'paste'

const STEPS = [
  'Allow Circle to take the USDC, in your EVM wallet',
  'Send it from Base Sepolia',
  'Circle confirms it, and Veil delivers it on Stellar',
]
const ORDER: Record<Phase, number> = { idle: -1, approving: 0, burning: 1, attesting: 2, delivered: 3 }

const short = (text: string) => `${text.slice(0, 6)}…${text.slice(-6)}`
/** CCTP's 6-decimal USDC units as text. */
const usdc = (units: bigint) => formatStellarUsdc(units * STELLAR_UNITS_PER_CCTP_UNIT)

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

export default function OtherChainPage() {
  const router = useRouter()
  useInactivityLock()

  const network = getNetwork()
  const isTestnet = network.name === 'testnet'

  const [recipient, setRecipient] = useState<Recipient | null>(null)
  const [info, setInfo] = useState<DeliveryInfo | null | undefined>(undefined)
  const [hasEvm, setHasEvm] = useState(false)
  const [evmAccount, setEvmAccount] = useState<string | null>(null)
  // undefined while it is being read, null if it could not be.
  const [evmUsdc, setEvmUsdc] = useState<bigint | null | undefined>(undefined)
  const [amountText, setAmountText] = useState('1')
  const [fast, setFast] = useState(true)
  const [pasted, setPasted] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [burnHash, setBurnHash] = useState<string | null>(null)
  const [waiting, setWaiting] = useState<string | null>(null)
  const [result, setResult] = useState<Delivered | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [flow, setFlow] = useState<Flow | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const wallet = walletSession.getItem('invisible_wallet_address')
    if (!wallet) { router.replace('/lock'); return }
    if (!isTestnet) return
    setHasEvm(injectedEvm() !== null)
    void fetchDeliveryInfo().then(setInfo)
    void depositRecipient({
      spending: spendingAccount(),
      wallet,
      horizonUrl: network.horizonUrl,
      usdcIssuer: USDC_TESTNET_ISSUER,
    }).then(setRecipient)
  }, [router, isTestnet, network.horizonUrl])

  const feeBps = info?.sources.find((s) => s.domain === BASE_SEPOLIA.domain)?.fastFeeBps ?? null
  const useFast = fast && feeBps !== null
  const amount = parseUsdc(amountText)
  const delivering = info !== null && info !== undefined

  const run = async (owner: Flow, what: string, work: () => Promise<void>) => {
    setBusy(what)
    setFlow(owner)
    setError(null)
    setResult(null)
    setBurnHash(null)
    try {
      await work()
    } catch (e) {
      setPhase('idle')
      setError(evmErrorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  /** Ask Veil to deliver `hash` until it is delivered. */
  const deliver = async (hash: string) => {
    setPhase('attesting')
    setWaiting(null)
    const done = await waitForDelivery(BASE_SEPOLIA.domain, hash, setWaiting)
    setResult(done)
    setPhase('delivered')
  }

  const onConnect = () =>
    run('send', 'connect', async () => {
      const provider = injectedEvm()
      if (!provider) throw new Error('No EVM wallet was found in this browser.')
      const account = await connectEvm(provider)
      await switchToChain(provider, BASE_SEPOLIA)
      setEvmUsdc(undefined)
      setEvmAccount(account)
      setEvmUsdc(await usdcOnSource(provider, BASE_SEPOLIA, account).catch(() => null))
    })

  const onSend = () =>
    run('send', 'send', async () => {
      const provider = injectedEvm()
      if (!provider || !recipient) return
      if (amount === null) throw new Error('Type an amount of USDC, such as 1 or 2.5.')
      const from = await connectEvm(provider)
      await switchToChain(provider, BASE_SEPOLIA)
      const held = await usdcOnSource(provider, BASE_SEPOLIA, from)
      setEvmAccount(from)
      setEvmUsdc(held)
      if (held < amount) throw new Error(`Your EVM wallet holds ${usdc(held)} USDC on Base Sepolia, less than ${usdc(amount)}.`)

      const sent = await sendDeposit({
        provider,
        chain: BASE_SEPOLIA,
        from,
        recipient: recipient.address,
        amount,
        feeBps: useFast ? feeBps : null,
        onStep: (step, hash) => {
          setPhase(step)
          if (hash) {
            setBurnHash(hash)
            // If the wait below is cut short, the transfer is one tap from being delivered later.
            setPasted(hash)
          }
        },
      })
      await deliver(sent)
      setEvmUsdc(await usdcOnSource(provider, BASE_SEPOLIA, from).catch(() => null))
    })

  const onPaste = () =>
    run('paste', 'paste', async () => {
      const hash = pasted.trim()
      if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('Paste a Base Sepolia transaction hash: 0x and 64 letters and digits.')
      setBurnHash(hash)
      await deliver(hash)
    })

  const who = (address: string) =>
    address === recipient?.address
      ? recipient.kind === 'spending' ? 'your spending account' : 'your wallet address'
      : short(address)

  const inFlight = phase === 'approving' || phase === 'burning' || phase === 'attesting'
  // A pasted transfer left Base Sepolia already: only the last step is still to come.
  const steps = flow === 'paste' ? [2] : [0, 1, 2]

  /** Progress, error and result of the flow, shown in the card where it started. */
  const status = (
    <div className="mt-5 flex flex-col gap-3" aria-live="polite">
      {inFlight && (
        <ol className="flex flex-col gap-3">
          {steps.map((i) => {
            const state = ORDER[phase] > i ? 'done' : ORDER[phase] === i ? 'now' : 'later'
            return (
              <li key={STEPS[i]} className="flex items-start gap-3 text-[13px]">
                <span
                  aria-hidden
                  className={`mt-[6px] h-2 w-2 shrink-0 rounded-full ${
                    state === 'done' ? 'bg-teal' : state === 'now' ? 'bg-gold animate-pulse' : 'bg-white/20'
                  }`}
                />
                <span className={state === 'later' ? 'text-white/40' : 'text-off-white'}>
                  {STEPS[i]}
                  {state === 'done' ? ': done' : state === 'now' ? '…' : ''}
                </span>
              </li>
            )
          })}
        </ol>
      )}
      {phase === 'attesting' && waiting && <p className={hint}>{waiting}</p>}

      {error && (
        <p className="text-[13px] leading-relaxed break-words text-red-400" role="alert">
          {error}
        </p>
      )}

      {result && (
        <div className="rounded-[14px] border border-[rgba(45,212,191,0.35)] px-4 py-3">
          <p className="text-[13px] leading-relaxed text-off-white" role="status">
            {result.status === 'delivered'
              ? `Delivered ${result.amount} USDC to ${who(result.recipient)}. Veil paid the Stellar fee of ${result.feeXlm} XLM.`
              : `This transfer was already delivered: ${result.amount} USDC to ${who(result.recipient)}.`}
          </p>
          {recipient?.kind === 'wallet' && result.recipient === recipient.address && (
            <p className={`${hint} mt-2`}>
              The dashboard shows it in your wallet address and offers to move it to your spending account, where Send,
              Swap and Pay can use it.
            </p>
          )}
          {result.status === 'delivered' && (
            <a
              className={`${hint} underline mt-2 inline-block`}
              href={`https://stellar.expert/explorer/testnet/tx/${result.hash}`}
              target="_blank"
              rel="noreferrer"
            >
              The delivery on Stellar Expert
            </a>
          )}
        </div>
      )}

      {burnHash && (inFlight || result || error) && (
        <p className={hint}>
          Base Sepolia transaction{' '}
          <a className="underline" href={`${BASE_SEPOLIA.explorer}/tx/${burnHash}`} target="_blank" rel="noreferrer">
            {short(burnHash)}
          </a>
        </p>
      )}
    </div>
  )

  return (
    <>
      <PageHeader title="From another chain" />

      <div className="mt-[26px] max-w-[560px] flex flex-col gap-5">
        <Card>
          <p className="text-[15px] font-semibold text-off-white mb-2">Bring USDC from another chain</p>
          <p className="text-[13px] leading-relaxed text-white/55">
            Send USDC from Base Sepolia to this wallet. Circle moves it across with CCTP, and Veil pays the Stellar
            fee, so you need no XLM. You approve it in your EVM wallet, such as MetaMask.
          </p>
        </Card>

        {!isTestnet ? (
          <Card className="border-[rgba(220,38,38,0.35)]">
            <p className="text-[13px] leading-relaxed text-white/65">
              Deposits from other chains are on testnet only for now. You can try one with test money by switching the
              wallet to testnet in Settings.
            </p>
          </Card>
        ) : (
          <>
            <p className="text-[12px] text-teal" role="status">
              You are on testnet. Everything here uses test USDC, which has no value.
            </p>

            {info === null && (
              <Card className="border-[rgba(220,38,38,0.35)]">
                <p className="text-[13px] leading-relaxed text-white/65">
                  This server does not deliver deposits from other chains, so nothing sent here would arrive.
                </p>
              </Card>
            )}

            <Card>
              <SectionLabel>It arrives in</SectionLabel>
              {recipient ? (
                <>
                  <p className="mt-2 text-[13px] text-off-white">
                    {recipient.kind === 'spending' ? 'Your spending account' : 'Your wallet address'}
                  </p>
                  <p className="mt-1 font-mono text-[12px] text-white/55 break-all">{recipient.address}</p>
                  <p className={`${hint} mt-2`}>
                    {recipient.kind === 'spending'
                      ? 'It already accepts this USDC, so Send, Swap and Pay can use it at once.'
                      : 'It needs no setup. The dashboard shows it there and offers to move it to your spending account.'}
                  </p>
                </>
              ) : (
                <p className={`${hint} mt-2`}>Finding your address…</p>
              )}
            </Card>

            <Card>
              <SectionLabel>Send from Base Sepolia</SectionLabel>
              {!hasEvm ? (
                <p className={`${hint} mt-3`}>
                  To send from Base Sepolia, open this page in a browser with an EVM wallet, such as MetaMask. You can
                  still paste a transfer below.
                </p>
              ) : !evmAccount ? (
                <button type="button" className={`${quietButton} mt-4`} disabled={busy !== null || !delivering} onClick={onConnect}>
                  {busy === 'connect' ? 'Connecting…' : 'Connect your EVM wallet'}
                </button>
              ) : (
                <>
                  <div className="mt-3 flex justify-between text-[13px]">
                    <span className="text-white/50">EVM wallet</span>
                    <span className="text-off-white font-mono">{short(evmAccount)}</span>
                  </div>
                  <div className="mt-2 flex justify-between text-[13px]">
                    <span className="text-white/50">USDC on Base Sepolia</span>
                    <span className="text-off-white">{evmUsdc === undefined ? 'reading…' : evmUsdc === null ? 'could not be read' : `${usdc(evmUsdc)} USDC`}</span>
                  </div>

                  <label htmlFor="cctp-amount" className="block mt-5 text-[13px] text-white/55">
                    Amount in USDC
                  </label>
                  <input
                    id="cctp-amount"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="1"
                    value={amountText}
                    onChange={(e) => setAmountText(e.target.value)}
                    className={field}
                  />

                  <div className="flex flex-wrap gap-2 mt-4" role="radiogroup" aria-label="How fast">
                    {[
                      { value: true, label: 'Fast', off: feeBps === null },
                      { value: false, label: 'Standard, no fee', off: false },
                    ].map((choice) => (
                      <button
                        key={choice.label}
                        type="button"
                        role="radio"
                        aria-checked={useFast === choice.value}
                        disabled={choice.off}
                        onClick={() => setFast(choice.value)}
                        className={`px-4 py-2 rounded-pill text-[13px] border transition-colors disabled:opacity-40 ${
                          useFast === choice.value
                            ? 'bg-gold text-near-black border-gold font-semibold'
                            : 'border-border-dim text-white/60 hover:text-white/80'
                        }`}
                      >
                        {choice.label}
                      </button>
                    ))}
                  </div>
                  <p className={`${hint} mt-3`}>
                    {useFast && feeBps !== null
                      ? `Fast arrives quickly. Circle keeps up to ${amount === null ? '…' : usdc(fastMaxFee(amount, feeBps))} USDC of it.`
                      : 'Standard has no fee, but Circle waits until Base Sepolia’s blocks are final, which takes longer.'}{' '}
                    Your EVM wallet pays Base Sepolia’s gas in test ETH.
                  </p>

                  <PrimaryAction
                    className="mt-5"
                    disabled={busy !== null || amount === null || !recipient || !delivering}
                    onClick={onSend}
                  >
                    {busy === 'send' ? 'Sending…' : `Send ${amount === null ? '' : `${usdc(amount)} `}USDC to Veil`}
                  </PrimaryAction>
                </>
              )}
              {flow === 'send' && status}
            </Card>

            <Card>
              <SectionLabel>Already sent it?</SectionLabel>
              <p className={`${hint} mt-2`}>
                Paste the Base Sepolia transaction of a transfer to Stellar, made here or anywhere else, and Veil delivers
                it to the address it names.
              </p>
              <input
                aria-label="Base Sepolia transaction hash"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="0x…"
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                className={`${field} font-mono`}
              />
              <button
                type="button"
                className={`${quietButton} mt-4`}
                disabled={busy !== null || !pasted.trim() || !delivering}
                onClick={onPaste}
              >
                {busy === 'paste' ? 'Delivering…' : 'Deliver it'}
              </button>
              {flow === 'paste' && status}
            </Card>
          </>
        )}
      </div>
    </>
  )
}
