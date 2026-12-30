'use client'

/**
 * Perps, on testnet: go long or short on an asset's price in US dollars, with
 * leverage, using USDC from the spending account. Laid out as a trading
 * screen: the market's numbers across the top, the chart with the order
 * ticket beside it, and positions below.
 *
 * Each market is a contract (contracts-defi/perps) that holds its money and
 * does the arithmetic, priced by a price guard; lib/perpsMarkets.ts lists them
 * and lib/perps.ts reads them and builds the trades, only for a contract that
 * is the market listed. hooks/usePerps.ts keeps what is read of each. This
 * screen only runs the trades, after the passkey, and shows what the network
 * answered.
 */
import { useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ArrowUpRight, X } from 'lucide-react'

import { GuardPanel } from '@/components/perps/GuardPanel'
import { MarketBar } from '@/components/perps/MarketBar'
import { MarketPicker } from '@/components/perps/MarketPicker'
import { OrderTicket, leverageChoices, type Side } from '@/components/perps/OrderTicket'
import { PositionsPanel, closingKey, type HeldPosition, type PositionsTab } from '@/components/perps/PositionsPanel'
import { PriceChart, type ChartLine } from '@/components/perps/PriceChart'
import { Row, explorer, shortAddress } from '@/components/defi/screen'
import { EmptyTestWallet } from '@/components/defi/EmptyTestWallet'
import { TryTestnet } from '@/components/defi/TryTestnet'
import { priceNumber } from '@/components/perps/ui'
import { ShowAround } from '@/components/tour/ShowAround'
import { PageHeader, Pending } from '@/components/ui/primitives'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { pricesKey, usePerps } from '@/hooks/usePerps'
import { isPending } from '@/hooks/useReads'
import { useTestMoney } from '@/hooks/useTestMoney'
import { onceOnNetwork } from '@/components/defi/OnNetwork'
import { getNetwork } from '@/lib/network'
import { passkeyErrorMessage, requirePasskey } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { peekFeePayerAddress } from '@/lib/feePayer'
import { getTestUsdc } from '@/lib/payPerUse'
import {
  NotListedError,
  TEST_USDC_FOR_PERPS,
  buildCloseXdr,
  buildOpenXdr,
  formatUsdc,
  openProblem,
  openUnlessOvertaken,
  parseUsdc,
  perpsErrorMessage,
  previewOpen,
  readReturned,
  wholeCents,
} from '@/lib/perps'
import { HOUR_MS, chartWords, periodsFor } from '@/lib/perpsMarketData'
import { PERPS_MARKETS, marketBySlug, pairOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'
import { signAndSubmitSorobanXdr } from '@/lib/sorobanTx'
import { technicalDetail } from '@/lib/txFailed'
import { beginTx, endTx } from '@/lib/txState'
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { walletLocal, walletSession } from '@/lib/walletStorage'

/** Where this device keeps the market it last showed. */
const LAST_MARKET = 'veil_perps_market'

type Notice = { text: string; ok: boolean; hash?: string } | null

/** A sentence for whatever stopped a trade: the passkey, the contract or the network. */
function explain(e: unknown): string {
  return perpsErrorMessage(passkeyErrorMessage(e), technicalDetail(e))
}

/** What it draws depends on the network, which the server cannot know. */
export default onceOnNetwork(PerpsPage, <h1 className="sr-only">Perps</h1>)

function PerpsPage() {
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

  const testMoney = useTestMoney(isTestnet ? owner : null)

  const [chartMs, setChartMs] = useState<number>(15 * 60_000)
  const [side, setSide] = useState<Side>('long')
  const [amount, setAmount] = useState<string>('2')
  const [chosenLeverage, setLeverage] = useState<number>(5)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [tab, setTab] = useState<PositionsTab>('positions')

  // A period this market's chart does not offer (days, where the prices reach
  // back two days) shows hours instead, and the choice is kept for the next.
  const periods = periodsFor(current)
  const periodMs = periods.some((p) => p.ms === chartMs) ? chartMs : HOUR_MS

  const { markets, holdings, guards, trades, balances, prices, changes, readChart } = usePerps({
    network,
    owner,
    current,
    periodMs,
    enabled: account !== null,
    // Read again once the test money has come, as after a trade.
    busy: busy !== null || testMoney.filling,
  })

  useEffect(() => {
    // On mainnet there is only the way to testnet here, which needs no wallet.
    if (!isTestnet) return
    if (!walletSession.getItem('invisible_wallet_address')) {
      router.replace('/lock')
      return
    }
    setLast(walletLocal.getItem(LAST_MARKET))
    // Reading needs only the spending account's address, as on the dashboard:
    // in a session whose key is not set up yet, positions still show, and the
    // key is needed only when a trade is sent.
    const spending = peekFeePayerAddress()
    setAccount(
      spending
        ? { owner: spending }
        : { owner: null, error: new Error('This device has no spending account yet. Return to the dashboard and tap "Set up fee-payer".') },
    )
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
      setNotice(
        e instanceof UnconfirmedTransactionError
          ? { text: UNCONFIRMED_MESSAGE, ok: false, hash: e.hash }
          : isPasskeyCancellation(e)
            ? { text: 'Cancelled. Nothing was sent.', ok: true }
            : { text: explain(e), ok: false },
      )
    } finally {
      endTx()
      // Reads everything again too: hooks/usePerps.ts waits while a trade runs.
      setBusy(null)
    }
  }

  /** Confirm with the passkey, then sign and send from the spending account, `how` once or more. */
  const send = async (build: () => Promise<string>, how = (once: () => Promise<string>) => once()): Promise<string> => {
    await requirePasskey()
    const signerSecret = walletSession.getItem('veil_signer_secret') || walletLocal.getItem('veil_signer_secret')
    if (!signerSecret) throw new Error('Signing key not found. Please unlock the wallet again.')
    return how(async () =>
      signAndSubmitSorobanXdr({
        xdr: await build(),
        signerSecret,
        rpcUrl: network.rpcUrl,
        networkPassphrase: network.networkPassphrase,
      }),
    )
  }

  const market = markets[current.slug]?.value ?? null
  const marketPending = isPending(markets[current.slug])
  const price = market?.price ?? null
  // A market whose contract is not the one Veil lists shows nothing of its own.
  const refused = (slug: string) =>
    markets[slug]?.error instanceof NotListedError || holdings[slug]?.error instanceof NotListedError
  const currentRefused = refused(current.slug)

  // As much leverage as this market allows: its contract's own config once
  // read, its listing until then. A choice this market does not offer, made in
  // one that allows more, becomes the largest it offers below that.
  const maxLeverage = market?.config.maxLeverage ?? current.maxLeverage
  const offered = leverageChoices(maxLeverage)
  const leverage = offered.filter((l) => l <= chosenLeverage).pop() ?? offered[0]

  // A balance that could not be read again is unknown, not what it was before the last trade.
  const { usdc, xlm } = balances
  const noAccount = account?.error !== undefined
  const heldPending = isPending(usdc) && !noAccount
  const spendable = usdc?.error === undefined ? usdc?.value : undefined

  // Nor are the oracles known to agree because they did before the last read failed.
  const guard = guards[current.slug]
  const guardNow = guard?.error === undefined && !currentRefused ? (guard?.value ?? null) : null

  // Positions come from each market's last good read, so a refresh that fails
  // does not take a position, and its Close, off the screen. The markets whose
  // latest read failed are named beside them (positionsUnread).
  const positions: HeldPosition[] = PERPS_MARKETS.filter(({ slug }) => !refused(slug))
    .flatMap((info) =>
      (holdings[info.slug]?.value ?? []).map((held) => ({ ...held, info, market: markets[info.slug]?.value ?? null })),
    )
    .sort((a, b) => a.position.openedAt - b.position.openedAt)
  const here = positions.filter((p) => p.info === current)
  const positionsUnread = noAccount ? PERPS_MARKETS : PERPS_MARKETS.filter(({ slug }) => holdings[slug]?.error !== undefined)
  const positionsPending = !noAccount && PERPS_MARKETS.some((m) => isPending(holdings[m.slug]))
  /** A new account: nothing to trade with, and no trade it went into. */
  const needsUsdc = !testMoney.checking && !testMoney.empty && !positionsPending && positions.length === 0 && !spendable && spendable !== undefined
  const readError =
    account?.error ?? markets[current.slug]?.error ?? PERPS_MARKETS.map((m) => holdings[m.slug]?.error).find((e) => e !== undefined)

  /** A market's change over the last day: undefined while it is read, null when it could not be. */
  const changeOf = (info: PerpsMarketInfo) => {
    const read = changes[info.slug]
    if (read?.value !== undefined) return read.value
    return isPending(read) ? undefined : null
  }
  const chart = prices[pricesKey(current, periodMs)]

  const collateral = parseUsdc(amount)
  const preview =
    market && price !== null && collateral !== null && collateral > 0n
      ? previewOpen(market.config, collateral, leverage, side === 'long', price)
      : null
  const problem = testMoney.empty
    ? 'Your test wallet is empty. Fill it with test money first, at the top of this page.'
    : market ? openProblem({ market, collateral, leverage, held: spendable, openCount: here.length }) : null
  /** What a trade needs is on its way, or missing: nothing is offered that could only fail. */
  const held = busy ?? (testMoney.empty ? 'empty' : null)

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
      const hash = await send(() => buildOpenXdr(network, current, owner, side === 'long', collateral, leverage), openUnlessOvertaken)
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
      const hash = await send(() => buildCloseXdr(network, info, owner, position.id))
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

  const testUsdcButton = busy === 'faucet' ? 'Getting test USDC…' : `Get ${TEST_USDC_FOR_PERPS} test USDC`

  if (!isTestnet) {
    return (
      <>
        <PageHeader
          title="Perps"
          lead="Go long or short on XLM, BTC or ETH, at a price that two of three oracles must agree on. Perps run on testnet only for now, with test money."
          action={<ShowAround place="perps" />}
        />
        <div data-tour-instead="">
          <TryTestnet />
        </div>
      </>
    )
  }

  return (
    <>
      <div className="veil-perps" data-tour-hold={busy !== null || undefined}>
        <EmptyTestWallet money={testMoney} />
        {needsUsdc && (
          <section className="vw-prompt on-sand" aria-label="Test USDC">
            <div className="vw-prompt__text">
              <h2 className="veil-h3">First, get some test USDC</h2>
              <p className="veil-small">
                A trade is paid for in USDC. This swaps a little of your test XLM for {TEST_USDC_FOR_PERPS} of it.
              </p>
            </div>
            <div className="vw-prompt__go">
              <button type="button" className="veil-btn veil-btn--sm" onClick={onTestUsdc} disabled={held !== null}>
                {testUsdcButton}
              </button>
            </div>
          </section>
        )}
        <MarketBar
          around={<ShowAround place="perps" />}
          info={current}
          onChoose={() => setPicking(true)}
          market={market}
          pending={marketPending}
          inspection={guardNow}
          guardPending={!currentRefused && isPending(guard)}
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
          <p className="veil-error" role="alert">
            {explain(readError)}
          </p>
        )}

        {/* Placed by area (app/styles/perps.css): chart and ticket side by side
            where they fit, the chart across the top where they do not. */}
        <div className="veil-perps-grid">
          <section aria-label="Price chart" data-area="chart" className="veil-perps-chart">
            <div className="veil-perps-chart__top">
              <div role="radiogroup" aria-label="Chart period" className="veil-seg">
                {periods.map((i) => (
                  <button
                    key={i.label}
                    type="button"
                    role="radio"
                    aria-checked={periodMs === i.ms}
                    onClick={() => setChartMs(i.ms)}
                  >
                    {i.label}
                  </button>
                ))}
              </div>
              <p className="veil-hint">
                {chartWords(current).about} The gold line is the guard&apos;s price, used for every trade.
              </p>
            </div>
            <div className="veil-perps-chart__plot">
              <PriceChart
                market={current}
                points={chart?.value ?? null}
                intervalMs={periodMs}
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
            maxLeverage={maxLeverage}
            amount={amount}
            onAmount={setAmount}
            held={spendable}
            heldPending={heldPending}
            pending={marketPending}
            onShare={onShare}
            preview={preview}
            price={price}
            problem={problem}
            busy={held}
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
            positionsPending={positionsPending}
            positionsUnread={positionsUnread}
            market={market}
            busy={busy}
            onClose={onClose}
            onMarket={choose}
            trades={trades[current.slug]?.value ?? null}
            tradesFailed={trades[current.slug]?.error !== undefined}
            owner={owner}
          />

          <div data-area="side" className="veil-perps-side">
            <GuardPanel info={current} inspection={guardNow} failed={guard?.error !== undefined} refused={currentRefused} />

            <section aria-label="Your spending account" className="veil-perps-part">
              <header>
                <h2 className="veil-h3">Spending account</h2>
                {owner && (
                  <a
                    href={explorer('account', owner)}
                    target="_blank"
                    rel="noreferrer"
                    className="veil-mono veil-inline text-[0.875rem] text-muted"
                  >
                    {shortAddress(owner)}
                  </a>
                )}
              </header>
              <dl className="veil-rows">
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
              </dl>
              <button
                type="button"
                disabled={held !== null}
                onClick={onTestUsdc}
                className="veil-btn veil-btn--sm veil-btn--line"
              >
                {testUsdcButton}
              </button>
              <p className="veil-hint">
                Bought on the testnet exchange with this account&apos;s test XLM. It has no value.
              </p>
            </section>
          </div>
        </div>
      </div>

      {notice && (
        <div
          role={notice.ok ? 'status' : 'alert'}
          className={`veil-say ${notice.ok ? 'on-paper' : 'on-coral'}`}
        >
          <div className="flex items-start gap-3">
            <p>{notice.text}</p>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setNotice(null)}
              className="veil-say__close"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {notice.hash && (
            <a
              href={explorer('tx', notice.hash)}
              target="_blank"
              rel="noreferrer"
              className="veil-link"
            >
              See the transaction <ArrowUpRight size={18} aria-hidden="true" />
            </a>
          )}
        </div>
      )}
    </>
  )
}
