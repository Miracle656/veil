/**
 * Perps with the price guard, for the screens. Testnet only. Money comes from and
 * goes back to the spending account.
 */
import { holdsUsdc } from './money';
import { act, type Ended, type Ticket, type Told } from './act';
import { closed, mustBeOpen } from './open';
import { reading, ready, spendingAccount } from './read';
import { say } from './say';
import { forgetTrade, keepTrade, sentTrade, tradeOutcome, type SentTrade } from './unconfirmed';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { getTestUsdc } from '../shared/lib/payPerUse';
import {
  TEST_USDC_FOR_PERPS,
  buildCloseXdr,
  buildOpenXdr,
  formatUsdc,
  leverageOf,
  openProblem,
  openUnlessOvertaken,
  parseUsdc,
  perpsErrorMessage,
  previewOpen,
  readHoldings as readHoldingsOf,
  readMarket,
  readReturned,
  type OpenPreview,
  type PerpsMarket,
  type PerpsPosition,
  type PerpsQuote,
} from '../shared/lib/perps';
import { periodsFor, readDayChange, readPrices, readTrades as readTradesOf, type MarketTrade, type PricePoint } from '../shared/lib/perpsMarketData';
import { PERPS_MARKETS, marketBySlug, pairOf, type PerpsMarketInfo } from '../shared/lib/perpsMarkets';
import { formatGuardPrice, readGuardInspection, type GuardInspection } from '../shared/lib/priceGuard';
import { signAndSubmitSorobanXdr } from '../shared/lib/sorobanTx';
import { technicalDetail } from '../shared/lib/txFailed';
import { UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';

export { PERPS_MARKETS, formatGuardPrice, formatUsdc, marketBySlug, pairOf, periodsFor };
export type { GuardInspection, MarketTrade, OpenPreview, PerpsMarketInfo, PricePoint, SentTrade };

export type Side = 'long' | 'short';

/** One market as it is now. */
export interface MarketNow {
  info: PerpsMarketInfo;
  /** "BTC-USD". */
  pair: string;
  /** Null when it could not be read; `why` then says so. */
  market: PerpsMarket | null;
  why: string | null;
  /** The guard's price in dollars, as text with the market's own decimals. Null when it has none: nothing can trade. */
  price: string | null;
  /** Over the last day, in percent. Null when not known. */
  change: number | null;
  /** The most leverage a position can have. */
  maxLeverage: number;
  /** The largest position the pool can back now, in USDC units. */
  room: bigint | null;
}

/** An open position of the person's, valued now. */
export interface PositionNow {
  info: PerpsMarketInfo;
  pair: string;
  id: bigint;
  side: Side;
  position: PerpsPosition;
  /** Null when the guard has no price now: it cannot be closed either. */
  quote: PerpsQuote | null;
  leverage: number | null;
}

/** Why perps cannot be used on the network the app is on, or null. */
export const perpsClosed = async (): Promise<string | null> => closed('perps', (await ready()).name);

const nowOf = (info: PerpsMarketInfo, market: PerpsMarket | null, why: string | null, change: number | null): MarketNow => ({
  info,
  pair: pairOf(info),
  market,
  why,
  price: market?.price == null ? null : formatGuardPrice(market.price, info.digits),
  change,
  maxLeverage: market?.config.maxLeverage ?? info.maxLeverage,
  room: market ? (market.pool > market.reserved ? market.pool - market.reserved : 0n) : null,
});

/** Every market side by side. One that does not answer comes with `why`, and does not hold up the others. */
export function readMarkets(): Promise<MarketNow[]> {
  return reading((network) => {
    mustBeOpen('perps', network.name);
    return Promise.all(
      PERPS_MARKETS.map(async (info) => {
        const [market, change] = await Promise.all([
          readMarket(network, info).then((value) => ({ value, why: null }), (error: unknown) => ({ value: null, why: say(error) })),
          readDayChange(info).catch(() => null),
        ]);
        return nowOf(info, market.value, market.why, change);
      }),
    );
  });
}

/** What each oracle said, and what the guard made of it. */
export const readGuard = (info: PerpsMarketInfo): Promise<GuardInspection> =>
  reading((network) => {
    mustBeOpen('perps', network.name);
    return readGuardInspection(info, network);
  });

/** Prices for the chart, oldest first. `periodMs` is one of periodsFor(info). */
export const readChart = (info: PerpsMarketInfo, periodMs: number): Promise<PricePoint[]> => reading(() => readPrices(info, periodMs));

/** The market's trades of about the last day, newest first. Everybody's: `owner` says whose. */
export const readTrades = (info: PerpsMarketInfo): Promise<MarketTrade[]> => reading((network) => readTradesOf(network, info));

export interface Trader extends Ticket {
  /** USDC in units (7 decimals), or null when the account cannot hold USDC yet. */
  usdc: bigint | null;
  /** XLM it can spend, in units. */
  xlm: bigint;
  positions: PositionNow[];
  /** Markets whose positions could not be read, by pair. Say so: they are not known to be none. */
  unread: string[];
  /** A trade that is not confirmed yet. Until settleTrade says what became of it, nothing else is sent. */
  waiting: SentTrade | null;
}

/** What the person has. Null when there is no wallet on this phone for this network. */
export function readTrader(): Promise<Trader | null> {
  return reading(async (network) => {
    mustBeOpen('perps', network.name);
    const account = await spendingAccount();
    if (!account) return null;
    const unread: string[] = [];
    const [{ usdc, xlm }, ...held] = await Promise.all([
      holdsUsdc(account),
      ...PERPS_MARKETS.map(async (info): Promise<PositionNow[]> => {
        try {
          const [holdings, market] = await Promise.all([readHoldingsOf(network, info, account), readMarket(network, info)]);
          return holdings.map(({ position, quote }) => ({
            info,
            pair: pairOf(info),
            id: position.id,
            side: position.long ? ('long' as const) : ('short' as const),
            position,
            quote,
            leverage: leverageOf(position, market.config),
          }));
        } catch {
          unread.push(pairOf(info));
          return [];
        }
      }),
    ]);
    const positions = held.flat().sort((a, b) => a.position.openedAt - b.position.openedAt);
    return { network: network.name, account, usdc, xlm, positions, unread, waiting: sentTrade(network.name, account) };
  });
}

export interface OpenQuote extends Ticket {
  info: PerpsMarketInfo;
  side: Side;
  leverage: number;
  /** What goes in, in USDC units. */
  margin: bigint;
  /** Size, fees and the price at which it would be liquidated, straight after opening. */
  preview: OpenPreview;
}

/** What opening would do, or why it cannot be done. Asks no network. */
export function quoteOpen(args: {
  market: MarketNow;
  trader: Trader;
  side: Side;
  /** As typed: "2.5". */
  margin: string;
  leverage: number;
}): { ok: true; quote: OpenQuote } | { ok: false; why: string } {
  const { market: now, trader, side, leverage } = args;
  if (!now.market) return { ok: false, why: now.why ?? 'This market could not be read just now.' };
  if (trader.waiting) return { ok: false, why: WAITING };
  const margin = parseUsdc(args.margin);
  const openCount = trader.positions.filter(({ info }) => info.slug === now.info.slug).length;
  const problem = openProblem({ market: now.market, collateral: margin, leverage, held: trader.usdc, openCount });
  if (problem || margin === null || now.market.price === null) return { ok: false, why: problem ?? 'Enter how much USDC to put in.' };
  const preview = previewOpen(now.market.config, margin, leverage, side === 'long', now.market.price);
  return { ok: true, quote: { network: trader.network, account: trader.account, info: now.info, side, leverage, margin, preview } };
}

/** The leverage to offer in a market that allows up to `max`: the usual steps below it, and `max` itself. */
export function stepsOf(max: number): number[] {
  const most = Math.max(1, Math.floor(max));
  return [...[1, 2, 3, 5, 10].filter((step) => step < most), most];
}

/** What such a position would be, whether or not it can be opened. Null without a price: then nobody knows. */
export function previewOf({ market: now, side, margin, leverage }: { market: MarketNow; side: Side; margin: bigint; leverage: number }): OpenPreview | null {
  if (!now.market || now.market.price === null || margin <= 0n) return null;
  return previewOpen(now.market.config, margin, leverage, side === 'long', now.market.price);
}

/** What went into a position and what closing it now would give back: putIn + result - fees = back. Null without a price. */
export function sumsOf({ position, quote, leverage }: PositionNow): { putIn: bigint; result: bigint; fees: bigint; back: bigint } | null {
  if (!quote || !leverage) return null;
  const putIn = position.size / BigInt(leverage);
  return { putIn, result: quote.pnl, fees: putIn + quote.pnl - quote.equity, back: quote.equity };
}

export const WAITING = 'Your last trade is not confirmed yet. Wait until Veil knows what became of it.';

const words = (error: unknown) => perpsErrorMessage(say(error), technicalDetail(error));

/** Signs one call to a market and sends it, keeping its hash first. */
async function send(ticket: Ticket, what: string, build: () => Promise<string>): Promise<string> {
  const network = await ready();
  let hash = '';
  try {
    const sent = await signAndSubmitSorobanXdr({
      xdr: await build(),
      signerSecret: getFeePayerKeypair().secret(),
      rpcUrl: network.rpcUrl,
      networkPassphrase: network.networkPassphrase,
      onSending: (it) => {
        hash = it.hash;
        keepTrade(ticket.network, ticket.account, { hash, until: it.validUntil, what });
      },
    });
    forgetTrade(ticket.network, ticket.account, sent);
    return sent;
  } catch (error) {
    if (!(error instanceof UnconfirmedTransactionError)) forgetTrade(ticket.network, ticket.account, hash);
    throw error;
  }
}

function mayTrade(ticket: Ticket): void {
  mustBeOpen('perps', ticket.network);
  if (sentTrade(ticket.network, ticket.account)) throw new Error(WAITING);
}

/** Opens what was quoted. The value is the new position's number, or null when it could not be read. */
export function openPosition(quote: OpenQuote, told: Told<{ id: bigint | null }>): Promise<Ended<{ id: bigint | null }>> {
  const { info, side, leverage, margin, account } = quote;
  return act(
    quote,
    told,
    async () => {
      mayTrade(quote);
      const network = await ready();
      await requirePasskey();
      const what = `Open a ${leverage}x ${side} on ${pairOf(info)}`;
      const hash = await openUnlessOvertaken(() => send(quote, what, () => buildOpenXdr(network, info, account, side === 'long', margin, leverage)));
      return { hash, value: { id: await readReturned(network, hash) } };
    },
    words,
  );
}

/** Closes a position. The value is what came back to the spending account, in USDC units, or null when it could not be read. */
export function closePosition(held: PositionNow, ticket: Ticket, told: Told<{ paid: bigint | null }>): Promise<Ended<{ paid: bigint | null }>> {
  return act(
    { network: ticket.network, account: ticket.account },
    told,
    async () => {
      mayTrade(ticket);
      const network = await ready();
      await requirePasskey();
      const hash = await send(ticket, `Close ${held.pair} position ${held.id}`, () => buildCloseXdr(network, held.info, ticket.account, held.id));
      return { hash, value: { paid: await readReturned(network, hash) } };
    },
    words,
  );
}

/** Testnet: buys 10 test USDC with the account's test XLM, for a few positions. */
export function getUsdcForPerps(ticket: Ticket, told: Told<{ usdc: string }>): Promise<Ended<{ usdc: string }>> {
  return act({ network: ticket.network, account: ticket.account }, told, async () => {
    mustBeOpen('perps', ticket.network);
    await requirePasskey();
    return { hash: await getTestUsdc(TEST_USDC_FOR_PERPS), value: { usdc: TEST_USDC_FOR_PERPS } };
  });
}

/** Asks what became of the trade that is `waiting`. 'not-yet': ask again in a few seconds. */
export async function settleTrade(ticket: Ticket): Promise<'went-through' | 'did-not' | 'not-yet' | 'nothing'> {
  const trade = sentTrade(ticket.network, ticket.account);
  if (!trade) return 'nothing';
  const outcome = await tradeOutcome(ticket.network, trade);
  if (!outcome) return 'not-yet';
  forgetTrade(ticket.network, ticket.account, trade.hash);
  return outcome;
}
