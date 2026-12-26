/**
 * Swap, for the screen: what one coin gives of another now, and swapping them once.
 * It runs on the spending account: on testnet through Stellar's own exchange, on
 * mainnet through Soroswap. What was shown as the least is what is signed for.
 */
import type { QuoteResponse } from '@soroswap/sdk';
import { Horizon } from '@stellar/stellar-sdk';

import { getRegisteredAsset } from '../lib/assets';
import { fetchPlatformFee, type PlatformFee } from '../lib/platformFee';
import { getSdexQuote, sdexSwap } from '../lib/sdexSwap';
import { signAndSubmitSorobanXdr } from '../lib/sorobanTx';
import { buildSoroswapSwapXdr, ensureSwapOutTrustline, getSoroswapQuote, type SwapQuote } from '../lib/soroswap';
import { enhanceQuoteWithSpread } from '../lib/soroswapEnhanced';
import { classicAsset, noRouteMessage, sameSwapAsset, swapAssetLabel, swapDestinations, swapRouteInput, type SwapAsset } from '../lib/swapAssets';
import { inclusionFee } from '../shared/lib/fees';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';
import { TX_VALID_SECONDS } from '../shared/lib/txValidity';
import { balanceUnits } from '../shared/lib/yield/spending';
import { formatUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { reading, ready } from './read';
import { checkSwap } from './swapCheck';
import { forgetTrade, keepTrade, sentTrade, tradeOutcome, whatBecame, type Became } from './unconfirmed';

export { sameSwapAsset, swapAssetLabel };
export type { SwapAsset };

/** Half a percent: how much less than shown one accepts. */
export const SLIPPAGE_BPS = 50;
/** An order that costs more than this, with the gap between buying and selling, is not made. */
const MOST_IMPACT_PCT = 5;
/** What a coin that is held for the first time keeps aside, in units of XLM. */
export const LINE_RESERVE = 5_000_000n;

export type SwapCoin = SwapAsset & { name: string };

/** What can be swapped on `network`, each known by its issuer. XLM first. */
export const swapCoins = (network: 'mainnet' | 'testnet'): SwapCoin[] =>
  swapDestinations(network).map((asset) => ({ ...asset, name: asset.issuer ? (getRegisteredAsset(asset.code)?.name ?? asset.code) : 'Stellar Lumens' }));

export interface Price extends Ticket {
  from: SwapAsset;
  to: SwapAsset;
  pays: bigint;
  /** What comes back at the price of `at`. */
  gets: bigint;
  /** The least that is accepted. */
  least: bigint;
  at: number;
  /** Price impact and the gap between buying and selling, in percent; null: it could not be measured. */
  costs: number | null;
  /** What could not be measured, in words. */
  unmeasured: string | null;
  /** Why this order is not made. */
  refuse: string | null;
  /** The network's fee, as it is said. */
  fee: string;
  /** Veil's own fee, or null when there is none. This one is signed, and no other. */
  veilFee: PlatformFee | null;
  raw: SwapQuote | null;
}

/** The least that is accepted. The router's own figure when it has one, because that is what it builds: it rounds in its own way. */
function leastOf(gets: bigint, theirs: unknown): bigint {
  const mine = (gets * BigInt(10_000 - SLIPPAGE_BPS)) / 10_000n;
  const said = /^\d+$/.test(String(theirs)) ? BigInt(String(theirs)) : mine;
  return said >= mine - 2n && said <= gets ? said : mine;
}

/** What `pays` of `from` gives now. Throws a sentence when there is no way from one to the other. */
export function readPrice({ account, from, to, pays, first = false }: { account: string; from: SwapAsset; to: SwapAsset; pays: bigint; /** `to` is held for the first time: turning it on is one step more. */ first?: boolean }): Promise<Price> {
  return reading(async (network) => {
    const route = swapRouteInput(from, to, network.name, network.networkPassphrase);
    if (!route.ok) throw new Error(route.reason);
    const typed = formatUnits(pays);
    let quote: SwapQuote;
    if (network.name === 'testnet') {
      const found = await getSdexQuote(from, typed, to);
      if (!found) throw new Error(noRouteMessage(from, to, network.name));
      quote = { amountOut: balanceUnits(found.amountOut).toString(), priceImpact: 0, path: [], protocols: ['SDEX'], rawQuote: null, ttl: Date.now() + 30_000 };
    } else {
      const found = await getSoroswapQuote({ tokenIn: route.tokenIn, tokenOut: route.tokenOut, amountIn: pays.toString(), slippageBps: SLIPPAGE_BPS, feePayerAddress: account });
      if (!found.ok) throw new Error(found.kind === 'no-route' ? noRouteMessage(from, to, network.name) : found.reason);
      quote = found.quote;
    }
    const gets = BigInt(Math.floor(Number(quote.amountOut)));
    const [measured, veil] = await Promise.all([
      enhanceQuoteWithSpread(quote, from, to, Number(typed), MOST_IMPACT_PCT).catch(() => null),
      network.name === 'testnet' && !from.issuer ? fetchPlatformFee('XLM', Number(typed)).catch(() => null) : null,
    ]);
    const impact = measured?.impactAnalysis;
    return {
      network: network.name,
      account,
      from,
      to,
      pays,
      gets,
      least: leastOf(gets, quote.rawQuote?.otherAmountThreshold),
      at: Date.now(),
      costs: impact?.totalImpactPct ?? null,
      unmeasured: impact ? (impact.disclosure ?? null) : 'What this swap costs besides the price could not be measured just now.',
      refuse: measured?.shouldRefuse ? (measured.refusalReason ?? 'This swap costs too much of its price, so it is not made.') : null,
      // The network is paid for each step: the swap, turning the coin on, and Veil's own fee.
      fee: network.name === 'testnet' ? `${formatUnits(BigInt(inclusionFee()) * BigInt(1 + (first ? 1 : 0) + (veil ? 1 : 0)))} XLM` : 'Usually less than 0.02 XLM',
      veilFee: veil,
      raw: quote.rawQuote ? quote : null,
    };
  });
}

const WAITING = 'Your last swap is not confirmed yet, so nothing more was swapped. Wait until Veil knows what became of it.';
const MOVED = 'The price has moved since this was shown, so nothing was sent. Look at the new price, then try again.';

/** Throws while a swap of before may still go through, and once when it did: the person may be making it a second time. */
async function settleBefore({ network, account }: Ticket): Promise<void> {
  const before = sentTrade(network, account, 'swap');
  if (!before) return;
  const became = await tradeOutcome(network, before);
  if (!became) throw new Error(WAITING);
  forgetTrade(network, account, before.hash, 'swap');
  if (became === 'went-through') throw new Error(`Your last swap went through: ${before.what}. Nothing more was swapped now. Look at what you have, then swap again if you still want to.`);
}

/** What became of a swap that nobody confirmed. Null while that cannot be said: ask again in a few seconds. */
export async function settleSwap({ network, account }: Ticket, hash: string, until: number | null): Promise<Became | null> {
  const became = await whatBecame(network, hash, until ?? Math.floor(Date.now() / 1000) + TX_VALID_SECONDS);
  if (became) forgetTrade(network, account, hash, 'swap');
  return became;
}

/** The router's quote to build from: the one that was shown, or a new one that keeps what was shown as the least. */
async function quoteToBuild({ from, to, pays, least, raw }: Price, network: { name: 'mainnet' | 'testnet'; networkPassphrase: string }): Promise<QuoteResponse> {
  if (raw?.rawQuote && Date.now() <= raw.ttl) return raw.rawQuote;
  const route = swapRouteInput(from, to, network.name, network.networkPassphrase);
  if (!route.ok) throw new Error(route.reason);
  const ask = async (slippageBps: number) => {
    const found = await getSoroswapQuote({ tokenIn: route.tokenIn, tokenOut: route.tokenOut, amountIn: pays.toString(), slippageBps, feePayerAddress: '' });
    if (!found.ok) throw new Error('There is no price to swap at just now. Nothing was sent. Try again in a moment.');
    return { quote: found.quote.rawQuote!, gets: BigInt(Math.floor(Number(found.quote.amountOut))) };
  };
  // Half a percent below a new price can be less than what was shown. So it is given only the room that is left above that.
  const fresh = await ask(SLIPPAGE_BPS);
  const room = fresh.gets > least ? Number(((fresh.gets - least) * 10_000n) / fresh.gets) : 0;
  if (room < 1) throw new Error(MOVED);
  return room >= SLIPPAGE_BPS ? fresh.quote : (await ask(room)).quote;
}

/** Swaps what was shown, once. The value is what came back, or null when the network did not say. */
export function swap(price: Price, told: Told<bigint | null>): Promise<Ended<bigint | null>> {
  const { network: name, account, from, to, pays, least } = price;
  return act({ network: name, account }, told, async () => {
    if (price.refuse) throw new Error(price.refuse);
    await settleBefore(price);
    await requirePasskey();
    const secret = getFeePayerKeypair().secret();
    let sent: { hash: string; until: number | null } | null = null;
    // Written down first. When the phone cannot, it is not sent.
    const onSending = (it: { hash: string; until: number | null }) => {
      keepTrade(name, account, { ...it, what: `${formatUnits(pays)} ${from.code} for ${to.code}` }, 'swap');
      sent = it;
    };
    try {
      let hash: string;
      if (name === 'testnet') {
        hash = await sdexSwap({ signerSecret: secret, from, amountIn: formatUnits(pays), to, slippageBps: SLIPPAGE_BPS, least: formatUnits(least), veilFee: price.veilFee, onSending });
      } else {
        const network = await ready();
        // The router pays out only to an account that can hold the coin.
        await ensureSwapOutTrustline(secret, to);
        const xdr = await buildSoroswapSwapXdr(await quoteToBuild(price, network), account);
        hash = await signAndSubmitSorobanXdr({
          xdr,
          signerSecret: secret,
          rpcUrl: network.rpcUrl,
          networkPassphrase: network.networkPassphrase,
          horizonUrl: network.horizonUrl,
          check: (tx) => checkSwap(tx, { account, paid: classicAsset(from), pays, got: classicAsset(to), least, networkPassphrase: network.networkPassphrase }),
          onSending,
        });
      }
      forgetTrade(name, account, hash, 'swap');
      return { hash, value: await gotFrom(hash) };
    } catch (error) {
      const out = sent as { hash: string; until: number | null } | null;
      if (!out || error instanceof UnconfirmedTransactionError) throw error;
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      // On testnet, whatever is not an answer of the exchange's own is a lost one. The other way says so itself.
      if (name === 'testnet' && !(typeof status === 'number' && status >= 400 && status < 500 && status !== 408)) throw new UnconfirmedTransactionError('', out.hash, out.until);
      forgetTrade(name, account, out.hash, 'swap');
      throw error;
    }
  });
}

/** What the exchange paid out, from the ledger. */
async function gotFrom(hash: string): Promise<bigint | null> {
  try {
    const { horizonUrl } = await ready();
    const { records } = await new Horizon.Server(horizonUrl).operations().forTransaction(hash).call();
    const paid = records.find(({ type }) => String(type).startsWith('path_payment')) as { amount?: string } | undefined;
    return paid?.amount ? balanceUnits(paid.amount) : null;
  } catch {
    return null;
  }
}
