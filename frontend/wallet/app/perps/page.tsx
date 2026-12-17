'use client'

/**
 * Perps, on testnet: go long or short on XLM's price in US dollars, with
 * leverage, using USDC from the spending account. The market contract
 * (contracts-defi/perps) holds the money and does the arithmetic, priced by the
 * price guard; lib/perps.ts reads it and builds the trades. This screen only
 * runs them, after the passkey, and shows what the network answered.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'

import { Card, DisplayNumber, PageHeader, PrimaryAction, SectionLabel, Tag } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { getNetwork } from '@/lib/network'
import { passkeyErrorMessage, requirePasskey } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { getTestUsdc, spendingAccountAddress, spendingUnits } from '@/lib/payPerUse'
import {
  COLLATERAL_CHOICES,
  LEVERAGE_CHOICES,
  TESTNET_PERPS_MARKET,
  TEST_USDC_FOR_PERPS,
  buildCloseXdr,
  buildOpenXdr,
  formatPnl,
  formatPrice,
  formatUsdc,
  leverageOf,
  openProblem,
  parseUsdc,
  percentFrom,
  perpsErrorMessage,
  previewOpen,
  readHoldings,
  readMarket,
  readReturned,
  type PerpsHolding,
  type PerpsMarket,
} from '@/lib/perps'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import { beginTx, endTx } from '@/lib/txState'
import { walletLocal, walletSession } from '@/lib/walletStorage'

const hint = 'text-[12px] leading-relaxed text-white/45'
const body = 'text-[13px] leading-relaxed text-white/55'
const input =
  'w-full bg-surface-md border border-border-strong rounded-[14px] px-4 py-3 text-off-white text-[14px] outline-none focus:border-gold'
const quietButton =
  'px-4 py-2.5 rounded-pill text-[13px] border border-border-strong text-off-white hover:border-gold transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
const choice = (on: boolean) =>
  `px-4 py-2 rounded-pill text-[13px] border transition-colors ${
    on ? 'bg-gold text-near-black border-gold font-semibold' : 'border-border-dim text-white/60 hover:text-white/80'
  }`
const gain = (units: bigint) => (units > 0n ? 'text-teal' : units < 0n ? 'text-[#FF8A80]' : 'text-off-white')

const explorer = (kind: 'tx' | 'contract', id: string) => `https://stellar.expert/explorer/testnet/${kind}/${id}`
/** How often the market and positions are read again while the screen is open. */
const REFRESH_MS = 30_000

type Side = 'long' | 'short'
type Notice = { text: string; ok: boolean; hash?: string } | null

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-[6px] text-[13px]">
      <span className="text-white/55">{label}</span>
      <span className="text-off-white text-right">{children}</span>
    </div>
  )
}

/** A sentence for whatever stopped a trade: the passkey, the contract or the network. */
function explain(e: unknown): string {
  return perpsErrorMessage(passkeyErrorMessage(e))
}

export default function PerpsPage() {
  const router = useRouter()
  useInactivityLock()

  const network = getNetwork()
  const isTestnet = network.name !== 'mainnet'

  const [owner, setOwner] = useState<string | null>(null)
  const [market, setMarket] = useState<PerpsMarket | null>(null)
  const [holdings, setHoldings] = useState<PerpsHolding[] | null>(null)
  const [held, setHeld] = useState<bigint | null | undefined>(undefined)
  const [readError, setReadError] = useState<string | null>(null)
  const [side, setSide] = useState<Side>('long')
  const [amount, setAmount] = useState<string>('2')
  const [leverage, setLeverage] = useState<number>(5)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)

  const refresh = useCallback(
    async (who: string) => {
      const [m, h, usdc] = await Promise.allSettled([readMarket(network), readHoldings(network, who), spendingUnits('USDC')])
      if (m.status === 'fulfilled') setMarket(m.value)
      if (h.status === 'fulfilled') setHoldings(h.value)
      // Unknown, not zero.
      setHeld(usdc.status === 'fulfilled' ? usdc.value : undefined)
      const failed = [m, h].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
      setReadError(failed ? explain(failed.reason) : null)
    },
    [network],
  )

  useEffect(() => {
    if (!walletSession.getItem('invisible_wallet_address')) {
      router.replace('/lock')
      return
    }
    if (!isTestnet) return
    try {
      const who = spendingAccountAddress()
      setOwner(who)
      void refresh(who)
    } catch (e) {
      setReadError(e instanceof Error ? e.message : String(e))
    }
  }, [router, isTestnet, refresh])

  // Prices move: read the market again every half minute, between trades.
  useEffect(() => {
    if (!owner || busy) return
    const timer = setInterval(() => void refresh(owner), REFRESH_MS)
    return () => clearInterval(timer)
  }, [owner, busy, refresh])

  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what)
    setNotice(null)
    beginTx()
    try {
      await work()
    } catch (e) {
      setNotice(isPasskeyCancellation(e) ? { text: 'Cancelled. Nothing was sent.', ok: true } : { text: explain(e), ok: false })
    } finally {
      endTx()
      setBusy(null)
      if (owner) void refresh(owner)
    }
  }

  /** Confirm with the passkey, then sign and send from the spending account. */
  const send = async (build: () => Promise<string>): Promise<string> => {
    await requirePasskey()
    const signerSecret = walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
    if (!signerSecret) throw new Error('Signing key not found. Please unlock the wallet again.')
    return signAndSubmitSorobanXdr({
      xdr: await build(),
      signerSecret,
      rpcUrl: network.rpcUrl,
      networkPassphrase: network.networkPassphrase,
    })
  }

  const collateral = parseUsdc(amount)
  const preview =
    market?.price && collateral !== null && collateral > 0n
      ? previewOpen(market.config, collateral, leverage, side === 'long', market.price)
      : null
  const problem = market
    ? openProblem({ market, collateral, leverage, held, openCount: holdings?.length ?? 0 })
    : null

  const onOpen = () =>
    run('open', async () => {
      if (!owner || collateral === null) return
      const hash = await send(() => buildOpenXdr(network, owner, side === 'long', collateral, leverage))
      const id = await readReturned(network, hash)
      setNotice({
        text: `Opened ${id === null ? 'a' : `position ${id}, a`} ${leverage}x ${side} with ${formatUsdc(collateral)} USDC.`,
        ok: true,
        hash,
      })
    })

  const onClose = (holding: PerpsHolding) =>
    run(`close-${holding.position.id}`, async () => {
      if (!owner) return
      const hash = await send(() => buildCloseXdr(network, owner, holding.position.id))
      const paid = await readReturned(network, hash)
      setNotice({
        text:
          paid === null
            ? `Closed position ${holding.position.id}.`
            : `Closed position ${holding.position.id}. ${formatUsdc(paid)} USDC came back to your spending account.`,
        ok: true,
        hash,
      })
    })

  const onTestUsdc = () =>
    run('faucet', async () => {
      const hash = await getTestUsdc(TEST_USDC_FOR_PERPS)
      setNotice({ text: `Added ${TEST_USDC_FOR_PERPS} test USDC to your spending account.`, ok: true, hash })
    })

  if (!isTestnet) {
    return (
      <>
        <PageHeader title="Perps" />
        <div className="mt-[26px] max-w-[560px]">
          <Card>
            <p className={body}>
              Perps run on testnet only for now. Switch the wallet to testnet in Settings to try them with test money.
            </p>
          </Card>
        </div>
      </>
    )
  }

  const price = market?.price ?? null

  return (
    <>
      <PageHeader title="Perps" action={<Tag tone="teal">Testnet</Tag>} />

      <div className="mt-[26px] max-w-[560px] flex flex-col gap-5">
        <Card>
          <p className="text-[15px] font-semibold text-off-white mb-2">Go long or short on XLM</p>
          <p className={body}>
            Go long if you think XLM&apos;s price in dollars will rise, or short if you think it will fall, with up to
            10x leverage. You put in USDC; a contract on Stellar holds it and pays you back when you close. Every trade
            uses one price that three oracles agree on, and nothing trades when they don&apos;t.
          </p>
          <p className="text-[12px] text-teal mt-3" role="status">
            You are on testnet. Everything here uses test USDC, which has no value.
          </p>
        </Card>

        {notice && (
          <Card className={notice.ok ? 'border-[rgba(45,212,191,0.35)]' : 'border-[rgba(220,38,38,0.35)]'}>
            <p
              className={`text-[13px] leading-relaxed break-words ${notice.ok ? 'text-off-white' : 'text-red-400'}`}
              role={notice.ok ? 'status' : 'alert'}
            >
              {notice.text}
            </p>
            {notice.hash && (
              <a
                href={explorer('tx', notice.hash)}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-[12px] text-gold hover:underline mt-2 inline-block"
              >
                Transaction {notice.hash.slice(0, 8)}…{notice.hash.slice(-8)}
              </a>
            )}
          </Card>
        )}

        {readError && (
          <p className="text-[13px] text-[#FF8A80]" role="alert">
            {readError}
          </p>
        )}

        <Card>
          <div className="flex justify-between items-start gap-4">
            <div>
              <SectionLabel>XLM in US dollars</SectionLabel>
              <DisplayNumber size={40} className="mt-3">
                {price === null ? (market ? 'No price' : '…') : formatPrice(price)}
              </DisplayNumber>
            </div>
            <Tag tone={price === null ? 'dim' : 'teal'}>{price === null ? 'Paused' : 'Agreed'}</Tag>
          </div>
          <p className={`${hint} mt-3`}>
            From Veil&apos;s price guard: the middle of Reflector, RedStone and Chainlink. When they disagree or are out
            of date, the guard gives no price and nothing opens or closes.
          </p>
          {market && (
            <div className="mt-4 pt-3 border-t border-border-dim">
              <Line label="Pool that pays winners">{formatUsdc(market.pool, 2)} USDC</Line>
              <Line label="Held back for open positions">{formatUsdc(market.reserved, 2)} USDC</Line>
              <Line label="Open long / short">
                {formatUsdc(market.longSize, 2)} / {formatUsdc(market.shortSize, 2)} USDC
              </Line>
            </div>
          )}
        </Card>

        <Card>
          <SectionLabel>Open a position</SectionLabel>
          <div className="flex flex-wrap gap-2 mt-3" role="radiogroup" aria-label="Long or short">
            {(['long', 'short'] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => setSide(s)} className={choice(side === s)}>
                {s === 'long' ? 'Long: XLM goes up' : 'Short: XLM goes down'}
              </button>
            ))}
          </div>

          <label className="block mt-5 text-[13px] text-white/55" htmlFor="perps-collateral">
            You put in, in USDC
          </label>
          <input
            id="perps-collateral"
            className={`${input} mt-2`}
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <div className="flex flex-wrap gap-2 mt-2">
            {COLLATERAL_CHOICES.map((c) => (
              <button key={c} type="button" onClick={() => setAmount(c)} className={choice(amount === c)}>
                {c} USDC
              </button>
            ))}
          </div>

          <p className="mt-5 text-[13px] text-white/55">Leverage</p>
          <div className="flex flex-wrap gap-2 mt-2" role="radiogroup" aria-label="Leverage">
            {LEVERAGE_CHOICES.map((l) => (
              <button key={l} type="button" role="radio" aria-checked={leverage === l} onClick={() => setLeverage(l)} className={choice(leverage === l)}>
                {l}x
              </button>
            ))}
          </div>

          {preview && price !== null && (
            <div className="mt-5 pt-3 border-t border-border-dim">
              <Line label="Position size">{formatUsdc(preview.size)} USDC</Line>
              <Line label="Opening fee, 0.10%">{formatUsdc(preview.openFee)} USDC</Line>
              <Line label="Stays in the position">{formatUsdc(preview.collateral)} USDC</Line>
              <Line label="Can be liquidated if XLM reaches">
                {formatPrice(preview.liquidationPrice)}{' '}
                <span className="text-white/45">
                  ({Math.abs(percentFrom(price, preview.liquidationPrice)).toFixed(1)}%{' '}
                  {side === 'long' ? 'below' : 'above'} now)
                </span>
              </Line>
              <Line label="Holding fee">{formatUsdc(preview.holdFeePerDay)} USDC a day</Line>
              <Line label="Closing fee, 0.10%">{formatUsdc(preview.closeFee)} USDC</Line>
            </div>
          )}

          {market && problem && (
            <p className="text-[13px] text-[#FF8A80] mt-3" role="alert">
              {problem}
            </p>
          )}

          <PrimaryAction className="mt-5" onClick={onOpen} disabled={!market || !!problem || busy !== null}>
            {busy === 'open' ? 'Opening…' : `Open ${leverage}x ${side}`}
          </PrimaryAction>
          <p className={`${hint} mt-3`}>
            Your passkey confirms it. The USDC comes from your spending account, which also pays the network fee in test
            XLM.
          </p>
        </Card>

        <Card>
          <SectionLabel>Your positions</SectionLabel>
          {holdings === null ? (
            <p className={`${body} mt-2`}>Reading…</p>
          ) : holdings.length === 0 ? (
            <p className={`${body} mt-2`}>None open.</p>
          ) : (
            <div className="flex flex-col">
              {holdings.map((holding, i) => {
                const { position, quote } = holding
                const last = i === holdings.length - 1
                return (
                  <div
                    key={position.id.toString()}
                    className={`py-4 ${last ? '' : 'border-b border-[rgba(255,255,255,0.06)]'}`}
                  >
                    <div className="flex justify-between items-center gap-3">
                      <span className="text-[14px] text-off-white">
                        {position.long ? 'Long' : 'Short'} {market ? `${leverageOf(position, market.config)}x ` : ''}·{' '}
                        {formatUsdc(position.size, 2)} USDC
                      </span>
                      {quote ? (
                        <span className={`font-mono text-[14px] ${gain(quote.pnl)}`}>{formatPnl(quote.pnl)} USDC</span>
                      ) : (
                        <Tag>No price</Tag>
                      )}
                    </div>
                    <Line label="Opened at">{formatPrice(position.entryPrice)}</Line>
                    {quote ? (
                      <>
                        <Line label="Can be liquidated if XLM reaches">{formatPrice(quote.liquidationPrice)}</Line>
                        <Line label="Closing now pays you">{formatUsdc(quote.equity > 0n ? quote.equity : 0n)} USDC</Line>
                        {quote.liquidatable && (
                          <p className="text-[12px] text-[#FF8A80] mt-1">
                            It has fallen to its liquidation level: anyone can close it now, and most of what is left goes
                            to the pool.
                          </p>
                        )}
                      </>
                    ) : (
                      <p className={`${hint} mt-1`}>
                        The guard has no agreed price right now, so this cannot be valued or closed. It stays open.
                      </p>
                    )}
                    <div className="flex items-center gap-3 mt-3">
                      <button
                        type="button"
                        className={quietButton}
                        aria-label={`Close position ${position.id}`}
                        disabled={busy !== null || !quote}
                        onClick={() => onClose(holding)}
                      >
                        {busy === `close-${position.id}` ? 'Closing…' : 'Close'}
                      </button>
                      <span className={hint}>Position {position.id.toString()}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </Card>

        <Card>
          <SectionLabel>Your spending account</SectionLabel>
          <Line label="Holds">
            {held === undefined ? 'could not be read' : held === null ? 'no USDC yet' : `${formatUsdc(held)} USDC`}
          </Line>
          <button type="button" className={`${quietButton} mt-3`} disabled={busy !== null} onClick={onTestUsdc}>
            {busy === 'faucet' ? 'Getting test USDC…' : `Get ${TEST_USDC_FOR_PERPS} test USDC`}
          </button>
          <p className={`${hint} mt-3`}>
            Test USDC is bought on the testnet exchange with your account&apos;s test XLM.
          </p>
        </Card>

        <Card>
          <SectionLabel>How it works</SectionLabel>
          <ul className={`${body} mt-2 list-disc pl-5 flex flex-col gap-1`}>
            <li>Leverage multiplies both what you win and what you lose.</li>
            <li>Fees: 0.10% of the size to open and again to close, and 0.03% a day while it is open. They go to the pool.</li>
            <li>
              When a position&apos;s value falls to 1% of its size, anyone can liquidate it: close it for a small reward,
              so the pool can always pay.
            </li>
            <li>A win is capped at the position&apos;s size, and paid from the pool.</li>
          </ul>
          <p className={`${hint} mt-3`}>
            The{' '}
            <a href={explorer('contract', TESTNET_PERPS_MARKET)} target="_blank" rel="noreferrer" className="text-gold hover:underline">
              market contract
            </a>{' '}
            has no owner and cannot be changed. Its code is built and attested in public (SEP-55).
          </p>
        </Card>
      </div>
    </>
  )
}
