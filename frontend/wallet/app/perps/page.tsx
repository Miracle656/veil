'use client'

/**
 * Perps, on testnet: go long or short on an asset's price in US dollars, with
 * leverage, using USDC from the spending account. Laid out as a trading
 * screen: the market's numbers across the top, the chart with the order
 * ticket beside it, and positions below.
 *
 * Each market is a contract (contracts-defi/perps) that holds its money and
 * does the arithmetic, priced by a price guard; lib/perpsMarkets.ts lists them
 * and lib/perps.ts reads them and builds the trades. hooks/usePerps.ts keeps
 * what is read of each. This screen only runs the trades, after the passkey,
 * and shows what the network answered.
 */
import { useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'

import { GuardPanel } from '@/components/perps/GuardPanel'
import { MarketBar } from '@/components/perps/MarketBar'
import { MarketPicker } from '@/components/perps/MarketPicker'
import { OrderTicket, type Side } from '@/components/perps/OrderTicket'
import { PositionsPanel, closingKey, type HeldPosition, type PositionsTab } from '@/components/perps/PositionsPanel'
import { PriceChart, type ChartLine } from '@/components/perps/PriceChart'
import { Row, explorer, panel, shortAddress } from '@/components/defi/screen'
import { priceNumber } from '@/components/perps/ui'
import { Pending, Tag } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { candlesKey, usePerps } from '@/hooks/usePerps'
import { isPending } from '@/hooks/useReads'
import { getNetwork } from '@/lib/network'
import { passkeyErrorMessage, requirePasskey } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { getTestUsdc, spendingAccountAddress } from '@/lib/payPerUse'
import {
  TEST_USDC_FOR_PERPS,
  buildCloseXdr,
  buildOpenXdr,
  formatUsdc,
  openProblem,
  parseUsdc,
  perpsErrorMessage,
  previewOpen,
  readReturned,
  wholeCents,
} from '@/lib/perps'
import { CANDLE_INTERVALS, HOUR_MS, change24h } from '@/lib/perpsMarketData'
import { PERPS_MARKETS, marketBySlug, pairOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import { beginTx, endTx } from '@/lib/txState'
import { walletLocal, walletSession } from '@/lib/walletStorage'

/** Where this device keeps the market it last showed. */
const LAST_MARKET = 'veil_perps_market'

type Notice = { text: string; ok: boolean; hash?: string } | null

/** A sentence for whatever stopped a trade: the passkey, the contract or the network. */
function explain(e: unknown): string {
  return perpsErrorMessage(passkeyErrorMessage(e))
}

export default function PerpsPage() {
  const router = useRouter()
  useInactivityLock()

  const network = getNetwork()
  const isTestnet = network.name !== 'mainnet'

  // The address names the market; without one, the last shown on this device.
  const asked = useSearchParams().get('market')
  const [last, setLast] = useState<string | null>(null)
  const current = marketBySlug(asked ?? last)
  const [picking, setPicking] = useState(false)

  /** The account that trades, or why there is none. Null until the wallet has been asked, and nothing is read before. */
  const [account, setAccount] = useState<{ owner: string | null; error?: unknown } | null>(null)
  const owner = account?.owner ?? null

  const [chartMs, setChartMs] = useState<number>(15 * 60_000)
  const [side, setSide] = useState<Side>('long')
  const [amount, setAmount] = useState<string>('2')
  const [leverage, setLeverage] = useState<number>(5)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [tab, setTab] = useState<PositionsTab>('positions')

  const { markets, holdings, guards, trades, balances, candles, readChart } = usePerps({
    network,
    owner,
    current,
    periodMs: chartMs,
    enabled: account !== null,
    busy: busy !== null,
  })

  useEffect(() => {
    if (!walletSession.getItem('invisible_wallet_address')) {
      router.replace('/lock')
      return
    }
    if (!isTestnet) return
    setLast(walletLocal.getItem(LAST_MARKET))
    try {
      setAccount({ owner: spendingAccountAddress() })
    } catch (error) {
      setAccount({ owner: null, error })
    }
  }, [router, isTestnet])

  /** Shows a market, in place: Back still leaves the screen. */
  const choose = (info: PerpsMarketInfo) => {
    setPicking(false)
    walletLocal.setItem(LAST_MARKET, info.slug)
    window.history.replaceState(null, '', `/perps?market=${info.slug}`)
  }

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
      // Reads everything again too: hooks/usePerps.ts waits while a trade runs.
      setBusy(null)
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

  const market = markets[current.slug]?.value ?? null
  const marketPending = isPending(markets[current.slug])
  const price = market?.price ?? null

  // A balance that could not be read again is unknown, not what it was before the last trade.
  const { usdc, xlm } = balances
  const noAccount = account?.error !== undefined
  const heldPending = isPending(usdc) && !noAccount
  const spendable = usdc?.error === undefined ? usdc?.value : undefined

  // Nor are the oracles known to agree because they did before the last read failed.
  const guard = guards[current.slug]
  const guardNow = guard?.error === undefined ? (guard?.value ?? null) : null

  const positions: HeldPosition[] = PERPS_MARKETS.flatMap((info) =>
    (holdings[info.slug]?.value ?? []).map((held) => ({ ...held, info, market: markets[info.slug]?.value ?? null })),
  ).sort((a, b) => a.position.openedAt - b.position.openedAt)
  const here = positions.filter((p) => p.info === current)
  const positionsUnread = PERPS_MARKETS.filter(
    ({ slug }) => holdings[slug]?.value === undefined && (noAccount || holdings[slug]?.error !== undefined),
  )
  const readError =
    account?.error ?? markets[current.slug]?.error ?? PERPS_MARKETS.map((m) => holdings[m.slug]?.error).find((e) => e !== undefined)

  /** A market's change over the last day: undefined while it is read, null when it could not be. */
  const changeOf = (info: PerpsMarketInfo) => {
    const hourly = candles[candlesKey(info, HOUR_MS)]
    if (hourly?.value) return change24h(hourly.value)
    return isPending(hourly) ? undefined : null
  }
  const chart = candles[candlesKey(current, chartMs)]

  const collateral = parseUsdc(amount)
  const preview =
    market && price !== null && collateral !== null && collateral > 0n
      ? previewOpen(market.config, collateral, leverage, side === 'long', price)
      : null
  const problem = market ? openProblem({ market, collateral, leverage, held: spendable, openCount: here.length }) : null

  const lines: ChartLine[] = []
  for (const { position, quote } of here) {
    lines.push({ price: priceNumber(position.entryPrice), label: `Entry #${position.id}`, tone: 'dim' })
    if (quote) lines.push({ price: priceNumber(quote.liquidationPrice), label: `Liq. #${position.id}`, tone: 'red' })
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
      const hash = await send(() => buildOpenXdr(network, current.contract, owner, side === 'long', collateral, leverage))
      const id = await readReturned(network, hash)
      setTab('positions')
      setNotice({
        text:
          `Opened a ${leverage}x ${side} on ${pairOf(current)} with ${formatUsdc(collateral)} USDC` +
          (id === null ? '.' : `, as position ${id}.`),
        ok: true,
        hash,
      })
    })

  const onClose = ({ info, position }: HeldPosition) =>
    run(closingKey(info, position.id), async () => {
      if (!owner) return
      const hash = await send(() => buildCloseXdr(network, info.contract, owner, position.id))
      const paid = await readReturned(network, hash)
      setNotice({
        text:
          `Closed ${pairOf(info)} position ${position.id}.` +
          (paid === null ? '' : ` ${formatUsdc(paid)} USDC came back to your spending account.`),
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
          <h1 className="text-[17px] font-semibold text-off-white">Perps</h1>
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
      <MarketBar
        info={current}
        onChoose={() => setPicking(true)}
        market={market}
        pending={marketPending}
        inspection={guardNow}
        guardPending={isPending(guard)}
        change={changeOf(current)}
      />
      <MarketPicker
        open={picking}
        current={current}
        figures={(info) => ({
          market: isPending(markets[info.slug]) ? undefined : (markets[info.slug]?.value ?? null),
          change: changeOf(info),
        })}
        onPick={choose}
        onClose={() => setPicking(false)}
      />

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
              {current.chart.pair} average trade price on {current.chart.venue}.{' '}
              <span className="text-gold">Gold line</span>: the guard&apos;s price, used for every trade.
            </p>
          </div>
          <div className="relative h-[300px] md:h-[380px] xl:h-auto xl:flex-1 xl:min-h-[420px] mx-1 mb-2 mt-2">
            <PriceChart
              market={current}
              candles={chart?.value ?? null}
              intervalMs={chartMs}
              lines={lines}
              error={chart?.error === undefined ? null : explain(chart.error)}
              onRetry={readChart}
            />
          </div>
        </section>

        <OrderTicket
          area="ticket"
          info={current}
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
          problem={problem}
          busy={busy}
          ready={market !== null && owner !== null}
          onOpen={onOpen}
          onTestUsdc={onTestUsdc}
          testUsdcLabel={`Get ${TEST_USDC_FOR_PERPS} test USDC`}
        />

        <PositionsPanel
          area="positions"
          info={current}
          tab={tab}
          onTab={setTab}
          positions={positions}
          positionsPending={!noAccount && PERPS_MARKETS.some((m) => isPending(holdings[m.slug]))}
          positionsUnread={positionsUnread}
          market={market}
          busy={busy}
          onClose={onClose}
          onMarket={choose}
          trades={trades[current.slug]?.value ?? null}
          tradesFailed={trades[current.slug]?.error !== undefined}
          owner={owner}
        />

        <div data-area="side" className="flex flex-col gap-3 min-w-0">
          <GuardPanel info={current} inspection={guardNow} failed={guard?.error !== undefined} />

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
                {isPending(xlm) && !noAccount ? (
                  <Pending />
                ) : xlm?.error === undefined && xlm?.value != null ? (
                  formatUsdc(wholeCents(xlm.value), 2)
                ) : (
                  'could not be read'
                )}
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
