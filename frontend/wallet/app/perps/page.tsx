'use client'

/**
 * Perps, on testnet: go long or short on XLM's price in US dollars, with
 * leverage, using USDC from the spending account. Laid out as a trading
 * screen: the market's numbers across the top, the chart with the order
 * ticket beside it, and positions below.
 *
 * The market contract (contracts-defi/perps) holds the money and does the
 * arithmetic, priced by the price guard; lib/perps.ts reads it and builds the
 * trades. The chart and the market's trades come from lib/perpsMarketData.ts.
 * This screen only runs the trades, after the passkey, and shows what the
 * network answered.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Asset, Horizon } from '@stellar/stellar-sdk'

import { GuardPanel } from '@/components/perps/GuardPanel'
import { MarketBar } from '@/components/perps/MarketBar'
import { OrderTicket, type Side } from '@/components/perps/OrderTicket'
import { PositionsPanel, type PositionsTab } from '@/components/perps/PositionsPanel'
import { PriceChart, type ChartLine } from '@/components/perps/PriceChart'
import { Row, explorer, panel, shortAddress } from '@/components/defi/screen'
import { priceNumber } from '@/components/perps/ui'
import { Pending, Tag } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { getNetwork } from '@/lib/network'
import { passkeyErrorMessage, requirePasskey } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { getTestUsdc, spendingAccountAddress, spendingUnits } from '@/lib/payPerUse'
import {
  TEST_USDC_FOR_PERPS,
  buildCloseXdr,
  buildOpenXdr,
  formatUsdc,
  openProblem,
  parseUsdc,
  perpsErrorMessage,
  previewOpen,
  readHoldings,
  readMarket,
  readReturned,
  wholeCents,
  type PerpsHolding,
  type PerpsMarket,
} from '@/lib/perps'
import { CANDLE_INTERVALS, change24h, readCandles, readTrades, type Candle, type MarketTrade } from '@/lib/perpsMarketData'
import { TESTNET_XLM_SOURCES, readGuardInspection, type GuardInspection } from '@/lib/priceGuard'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import { beginTx, endTx } from '@/lib/txState'
import { walletLocal, walletSession } from '@/lib/walletStorage'

/** How often the market, positions and balances are read again while the screen is open. */
const REFRESH_MS = 30_000
const CANDLE_REFRESH_MS = 60_000
const HOUR_MS = 60 * 60_000

type Notice = { text: string; ok: boolean; hash?: string } | null

/** What the screen reads, each on its own. */
const PARTS = ['market', 'holdings', 'usdc', 'xlm', 'guard', 'trades'] as const
type Part = (typeof PARTS)[number]

/** A sentence for whatever stopped a trade: the passkey, the contract or the network. */
function explain(e: unknown): string {
  return perpsErrorMessage(passkeyErrorMessage(e))
}

/** The spending account's XLM in stroops, which has seven decimals like USDC. */
async function readXlm(horizonUrl: string, account: string): Promise<bigint | null> {
  const loaded = await new Horizon.Server(horizonUrl).loadAccount(account)
  const native = loaded.balances.find((b) => b.asset_type === 'native')
  return native ? parseUsdc(native.balance) : null
}

export default function PerpsPage() {
  const router = useRouter()
  useInactivityLock()

  const network = getNetwork()
  const isTestnet = network.name !== 'mainnet'
  const xlmContract = useMemo(() => Asset.native().contractId(network.networkPassphrase), [network])

  const [owner, setOwner] = useState<string | null>(null)
  const [market, setMarket] = useState<PerpsMarket | null>(null)
  const [holdings, setHoldings] = useState<PerpsHolding[] | null>(null)
  const [held, setHeld] = useState<bigint | null | undefined>(undefined)
  const [xlm, setXlm] = useState<bigint | null>(null)
  const [inspection, setInspection] = useState<GuardInspection | null>(null)
  const [trades, setTrades] = useState<MarketTrade[] | null>(null)
  /** Why a part could not be read the last time it was tried. */
  const [failed, setFailed] = useState<Partial<Record<Part, unknown>>>({})
  const lastRun = useRef(0)
  const shownRun = useRef<Partial<Record<Part, number>>>({})

  const [chartMs, setChartMs] = useState<number>(15 * 60_000)
  const chartShown = useRef(chartMs)
  chartShown.current = chartMs
  const [candles, setCandles] = useState<Candle[] | null>(null)
  const [candleError, setCandleError] = useState<string | null>(null)
  /** Undefined until they are read; null when they could not be. */
  const [hourly, setHourly] = useState<Candle[] | null | undefined>(undefined)

  const [side, setSide] = useState<Side>('long')
  const [amount, setAmount] = useState<string>('2')
  const [leverage, setLeverage] = useState<number>(5)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [tab, setTab] = useState<PositionsTab>('positions')

  const refresh = useCallback(
    async (who: string) => {
      const run = ++lastRun.current
      /** Shows a part as soon as it is read, unless a later refresh already has. */
      const read = async <T,>(part: Part, reading: Promise<T>, show: (value: T) => void) => {
        const late = () => (shownRun.current[part] ?? 0) > run
        try {
          const value = await reading
          if (late()) return
          show(value)
          setFailed((f) => ({ ...f, [part]: undefined }))
        } catch (e) {
          if (late()) return
          setFailed((f) => ({ ...f, [part]: e }))
        }
        shownRun.current[part] = run
      }
      await Promise.all([
        read('market', readMarket(network), setMarket),
        read('holdings', readHoldings(network, who), setHoldings),
        read('usdc', spendingUnits('USDC'), setHeld),
        read('xlm', readXlm(network.horizonUrl, who), setXlm),
        read('guard', readGuardInspection(xlmContract, TESTNET_XLM_SOURCES, network), setInspection),
        read('trades', readTrades(network), setTrades),
      ])
    },
    [network, xlmContract],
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
      setFailed(Object.fromEntries(PARTS.map((part) => [part, e])))
    }
  }, [router, isTestnet, refresh])

  // Prices move: read the market again every half minute, between trades.
  useEffect(() => {
    if (!owner || busy) return
    const timer = setInterval(() => void refresh(owner), REFRESH_MS)
    return () => clearInterval(timer)
  }, [owner, busy, refresh])

  const loadCandles = useCallback(async (ms: number) => {
    try {
      const next = await readCandles(ms)
      // A slower answer for a period no longer shown is dropped.
      if (ms !== chartShown.current) return
      setCandles(next)
      setCandleError(null)
    } catch (e) {
      if (ms === chartShown.current) setCandleError(e instanceof Error ? e.message : 'Prices could not be read.')
    }
  }, [])

  useEffect(() => {
    if (!isTestnet) return
    setCandles(null)
    void loadCandles(chartMs)
    const timer = setInterval(() => void loadCandles(chartMs), CANDLE_REFRESH_MS)
    return () => clearInterval(timer)
  }, [chartMs, isTestnet, loadCandles])

  // The day's change is read from hourly candles, whichever period the chart shows.
  useEffect(() => {
    if (!isTestnet) return
    const load = () =>
      readCandles(HOUR_MS)
        .then(setHourly)
        .catch(() => setHourly(null))
    void load()
    const timer = setInterval(load, 5 * 60_000)
    return () => clearInterval(timer)
  }, [isTestnet])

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

  const price = market?.price ?? null
  const marketPending = market === null && !failed.market
  // A balance that could not be read again is unknown, not what it was before the last trade.
  const spendable = failed.usdc ? undefined : held
  const heldPending = held === undefined && !failed.usdc
  const readError = failed.market ?? failed.holdings
  const collateral = parseUsdc(amount)
  const preview =
    market && price !== null && collateral !== null && collateral > 0n
      ? previewOpen(market.config, collateral, leverage, side === 'long', price)
      : null
  const problem = market ? openProblem({ market, collateral, leverage, held: spendable, openCount: holdings?.length ?? 0 }) : null
  const sizeXlm =
    preview && price !== null
      ? (Number(preview.size) / 1e7 / priceNumber(price)).toLocaleString(undefined, { maximumFractionDigits: 2 })
      : null
  const change = useMemo(() => hourly && change24h(hourly), [hourly])
  // Nor are the oracles known to agree because they did before the last read failed.
  const guardNow = failed.guard ? null : inspection

  const lines: ChartLine[] = []
  for (const h of holdings ?? []) {
    lines.push({ price: priceNumber(h.position.entryPrice), label: `Entry #${h.position.id}`, tone: 'dim' })
    if (h.quote) lines.push({ price: priceNumber(h.quote.liquidationPrice), label: `Liq. #${h.position.id}`, tone: 'red' })
  }
  if (preview) lines.push({ price: priceNumber(preview.liquidationPrice), label: 'Liq. if opened', tone: 'dim' })
  if (price !== null) lines.push({ price: priceNumber(price), label: 'Guard price', tone: 'gold' })

  /** A share of the spending account's USDC as the margin, rounded down to the cent. */
  const onShare = (percent: number) => {
    if (!spendable) return
    setAmount(formatUsdc(wholeCents((spendable * BigInt(percent)) / 100n), 2))
  }

  const onOpen = () =>
    run('open', async () => {
      if (!owner || collateral === null) return
      const hash = await send(() => buildOpenXdr(network, owner, side === 'long', collateral, leverage))
      const id = await readReturned(network, hash)
      setTab('positions')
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
      <div className={`${panel} max-w-[560px] p-6`}>
        <div className="flex items-center gap-3">
          <h1 className="text-[17px] font-semibold text-off-white">XLM-USD perps</h1>
          <Tag>Testnet only</Tag>
        </div>
        <p className="mt-3 text-[13px] leading-relaxed text-white/55">
          Perps run on testnet only for now. Switch the wallet to testnet in Settings to try them with test money.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 w-full max-w-[1440px]">
      <MarketBar market={market} pending={marketPending} inspection={guardNow} guardPending={!inspection && !failed.guard} change={change} />

      {readError !== undefined && (
        <p className="text-[12px] text-[#FF8A80]" role="alert">
          {explain(readError)}
        </p>
      )}

      {/* Placed by area (app/globals.css): chart and ticket side by side from
          1280px, the chart across the top below that. */}
      <div className="veil-perps-grid">
        <section aria-label="Price chart" data-area="chart" className={`${panel} flex flex-col min-w-0`}>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-3">
            <div role="radiogroup" aria-label="Chart period" className="flex gap-1">
              {CANDLE_INTERVALS.map((i) => (
                <button
                  key={i.label}
                  type="button"
                  role="radio"
                  aria-checked={chartMs === i.ms}
                  onClick={() => setChartMs(i.ms)}
                  className={`px-2.5 py-1 rounded-[6px] text-[12px] transition-colors ${
                    chartMs === i.ms ? 'bg-surface-md text-off-white' : 'text-white/45 hover:text-off-white'
                  }`}
                >
                  {i.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-white/40">
              XLM/USDC average trade price on Stellar&apos;s exchange, mainnet.{' '}
              <span className="text-gold">Gold line</span>: the guard&apos;s price, used for every trade.
            </p>
          </div>
          <div className="relative h-[300px] md:h-[380px] xl:h-auto xl:flex-1 xl:min-h-[420px] mx-1 mb-2 mt-2">
            <PriceChart
              candles={candles}
              intervalMs={chartMs}
              lines={lines}
              error={candleError}
              onRetry={() => void loadCandles(chartMs)}
            />
          </div>
        </section>

        <OrderTicket
          area="ticket"
          side={side}
          onSide={setSide}
          leverage={leverage}
          onLeverage={setLeverage}
          amount={amount}
          onAmount={setAmount}
          held={spendable}
          heldPending={heldPending}
          pending={marketPending}
          onShare={onShare}
          preview={preview}
          price={price}
          sizeXlm={sizeXlm}
          problem={problem}
          busy={busy}
          ready={market !== null && owner !== null}
          onOpen={onOpen}
          onTestUsdc={onTestUsdc}
          testUsdcLabel={`Get ${TEST_USDC_FOR_PERPS} test USDC`}
        />

        <PositionsPanel
          area="positions"
          tab={tab}
          onTab={setTab}
          holdings={holdings}
          holdingsFailed={!!failed.holdings}
          market={market}
          busy={busy}
          onClose={onClose}
          trades={trades}
          tradesFailed={!!failed.trades}
          owner={owner}
        />

        <div data-area="side" className="flex flex-col gap-3 min-w-0">
          <GuardPanel inspection={guardNow} failed={!!failed.guard} />

          <section aria-label="Your spending account" className={`${panel} p-4`}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[13px] font-semibold text-off-white">Spending account</h2>
              {owner && (
                <a
                  href={explorer('account', owner)}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-[11px] text-white/45 hover:text-gold"
                >
                  {shortAddress(owner)} ↗
                </a>
              )}
            </div>
            <div className="mt-2">
              <Row label="USDC">
                {heldPending ? <Pending /> : spendable === undefined ? 'could not be read' : spendable === null ? 'none yet' : formatUsdc(wholeCents(spendable), 2)}
              </Row>
              <Row label="XLM, for network fees">
                {failed.xlm ? 'could not be read' : xlm === null ? <Pending /> : formatUsdc(wholeCents(xlm), 2)}
              </Row>
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={onTestUsdc}
              className="mt-3 w-full py-2 rounded-[10px] border border-border-dim text-[12px] text-off-white hover:border-gold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {busy === 'faucet' ? 'Getting test USDC…' : `Get ${TEST_USDC_FOR_PERPS} test USDC`}
            </button>
            <p className="mt-2 text-[11px] leading-relaxed text-white/40">
              Bought on the testnet exchange with this account&apos;s test XLM. It has no value.
            </p>
          </section>
        </div>
      </div>

      {notice && (
        <div
          role={notice.ok ? 'status' : 'alert'}
          className={`fixed z-50 bottom-4 inset-x-4 lg:inset-x-auto lg:right-6 lg:bottom-6 lg:w-[380px] rounded-[16px] border bg-[var(--surface-raised)] p-4 shadow-2xl ${
            notice.ok ? 'border-[rgba(0,167,181,0.45)]' : 'border-[rgba(229,72,77,0.45)]'
          }`}
        >
          <div className="flex items-start gap-3">
            <p className={`flex-1 text-[13px] leading-relaxed break-words ${notice.ok ? 'text-off-white' : 'text-[#FF8A80]'}`}>
              {notice.text}
            </p>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setNotice(null)}
              className="text-[18px] leading-none text-white/40 hover:text-off-white"
            >
              ×
            </button>
          </div>
          {notice.hash && (
            <a
              href={explorer('tx', notice.hash)}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-block font-mono text-[12px] text-gold hover:underline"
            >
              Transaction {notice.hash.slice(0, 8)}…{notice.hash.slice(-8)}
            </a>
          )}
        </div>
      )}
    </div>
  )
}
