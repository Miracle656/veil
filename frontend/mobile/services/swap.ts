/**
 * Swap, for the screen: what one coin gives of another now, and swapping them once.
 * It runs on the spending account: on testnet through Stellar's own exchange, on
 * mainnet through Soroswap. What was shown as the least is what is signed for, and a
 * price far below the market's is not taken.
 */
import type { QuoteResponse } from '@soroswap/sdk';
import { Horizon, type Transaction } from '@stellar/stellar-sdk';

import { getRegisteredAsset } from '../lib/assets';
import { fairPrice, fiveDollarsOf } from '../lib/fairPrice';
import { feePayerMinimumXlm } from '../lib/feePayerCheck';
import { fetchPlatformFee, type PlatformFee } from '../lib/platformFee';
import { PRICE_MOVED, PriceMoved } from '../lib/priceMoved';
import { getSdexQuote, sdexSwap } from '../lib/sdexSwap';
import { signAndSubmitSorobanXdr } from '../lib/sorobanTx';
import { UNDER_LEAST, buildSoroswapSwapXdr, ensureSwapOutTrustline, getSoroswapQuote, type SwapQuote } from '../lib/soroswap';
import { classicAsset, noRouteMessage, sameSwapAsset, swapAssetLabel, swapDestinations, swapRouteInput, type SwapAsset } from '../lib/swapAssets';
import { inclusionFee } from '../shared/lib/fees';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { LOOK_LIMIT_MS, UnconfirmedTransactionError, withTimeLimit } from '../shared/lib/txUnconfirmed';
import { TX_VALID_SECONDS } from '../shared/lib/txValidity';
import { balanceUnits, freeXlm, type HorizonAccount } from '../shared/lib/yield/spending';
import { formatUnits, parseUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { reading, ready, type VeilNetwork } from './read';
import { say } from './say';
import { checkSwap } from './swapCheck';
import { forgetTrade, keepTrade, sentTrade, tradeOutcome, whatBecame, type Became } from './unconfirmed';

export { sameSwapAsset, swapAssetLabel };
export type { SwapAsset };

/** Half a percent: how much less than shown one accepts. */
export const SLIPPAGE_BPS = 50;
/** In percent: a swap that gives this much less than the market's price is warned about, and one that gives less than the second is not made. */
const WARN_LOST_PCT = 2;
const MOST_LOST_PCT = 5;
/** What a coin that is held for the first time keeps aside, in units of XLM. */
const LINE_RESERVE = 5_000_000n;
/**
 * What has to be free for the network's fees when a coin is turned on before the swap. What a contract asks for is known
 * only after that, so this is what 97 in 100 swaps on mainnet did not go over (of 539, December 2026).
 */
const FEES_WHEN_NEW = 1_000_000n;
/** The XLM that has to be free for a swap, beside what is paid. `first`: the coin is turned on for it. */
export const xlmNeeded = (first: boolean): bigint => (first ? LINE_RESERVE + FEES_WHEN_NEW : BigInt(Math.round(feePayerMinimumXlm() * 1e7)));
/** Said when a coin was turned on for a swap that then did not happen. */
export const turnedOnFor = ({ code }: SwapAsset): string => `${code} is turned on now, and ${formatUnits(LINE_RESERVE)} XLM of yours is set aside for it.`;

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
  /** How much less comes back than at the market's price (lib/fairPrice.ts), in percent. Null: that price is not known. */
  costs: number | null;
  /** What to know before this order is made. */
  warn: string | null;
  /** Why this order is not made. */
  refuse: string | null;
  /** The network's fee, as it is said. */
  fee: string;
  /** What Soroswap keeps of the sum, as it is said. What comes back is shown without it. Null on testnet, where Soroswap has no part. */
  exchangeFee: string | null;
  /** What it keeps in a payment beside the swap, in units of what is paid. This much is signed, and no more. */
  kept: bigint;
  /** Veil's own fee, or null when there is none. This one is signed, and no other. */
  veilFee: PlatformFee | null;
  /** `to` is held for the first time: turning it on is one step more. */
  first: boolean;
  raw: SwapQuote | null;
}

const getsOf = ({ amountOut }: SwapQuote): bigint => BigInt(amountOut);

/** The least that is accepted. The router's own figure when it has one, because that is what it builds: it rounds in its own way. */
function leastOf(quote: SwapQuote): bigint {
  const [gets, theirs] = [getsOf(quote), String(quote.rawQuote?.otherAmountThreshold)];
  const mine = (gets * BigInt(10_000 - SLIPPAGE_BPS)) / 10_000n;
  const said = /^\d+$/.test(theirs) ? BigInt(theirs) : mine;
  return said >= mine - 2n && said <= gets ? said : mine;
}

/**
 * What Soroswap is paid beside the swap. Its quote shows it where Stellar's own exchange is the way: what is not sent
 * through that. With a point it is in whole coins, and without one in the smallest unit: its pages have both.
 */
function keptOf({ rawQuote }: SwapQuote, pays: bigint): bigint {
  const swapped = String((rawQuote?.rawTrade as { source_amount?: unknown } | undefined)?.source_amount);
  const through = /^\d+$/.test(swapped) ? BigInt(swapped) : parseUnits(swapped);
  return through !== null && through < pays ? pays - through : 0n;
}

/** What the swap loses against `fair`, what one of `from` is worth in `to`, and what there is to say about it. */
function lossOf({ from, pays }: Pick<Price, 'from' | 'pays'>, gets: bigint, fair: number | null): Pick<Price, 'costs' | 'warn' | 'refuse'> {
  const lost = fair === null ? null : (1 - Number(gets) / (Number(pays) * fair)) * 100;
  // Nobody gives that much more than the market: then one of the two prices is not right.
  if (lost === null || lost < -MOST_LOST_PCT) return { costs: null, warn: null, refuse: null };
  const costs = Math.max(0, lost);
  const smaller = pays < BigInt(fiveDollarsOf(from)) * 10_000_000n ? '' : ' A smaller sum may get a better price.';
  return {
    costs,
    warn: costs >= WARN_LOST_PCT && costs <= MOST_LOST_PCT ? `You get ${costs.toFixed(2)}% less than at the market price.${smaller}` : null,
    refuse: costs > MOST_LOST_PCT ? `This price is ${costs.toFixed(2)}% worse than the market price, so Veil does not swap at it. Nothing was sent.${smaller}` : null,
  };
}

/** The exchange's quote. Throws a sentence when it has none, or when there is no way from one to the other. */
async function quoteOf({ account, from, to, pays }: Pick<Price, 'account' | 'from' | 'to' | 'pays'>, network: VeilNetwork, slippageBps = SLIPPAGE_BPS): Promise<SwapQuote> {
  const route = swapRouteInput(from, to, network.name, network.networkPassphrase);
  if (!route.ok) throw new Error(route.reason);
  if (network.name === 'testnet') {
    const found = await getSdexQuote(from, formatUnits(pays), to);
    if (!found) throw new Error(noRouteMessage(from, to, network.name));
    return { amountOut: balanceUnits(found.amountOut).toString(), path: [], protocols: ['SDEX'], rawQuote: null, ttl: Date.now() + 30_000 };
  }
  const found = await getSoroswapQuote({ tokenIn: route.tokenIn, tokenOut: route.tokenOut, amountIn: pays.toString(), slippageBps, feePayerAddress: account });
  if (!found.ok) throw new Error(found.kind === 'no-route' ? noRouteMessage(from, to, network.name) : found.reason);
  return found.quote;
}

/** What `pays` of `from` gives now. Throws a sentence when there is no way from one to the other. */
export function readPrice({ account, from, to, pays, first = false }: { account: string; from: SwapAsset; to: SwapAsset; pays: bigint; /** `to` is held for the first time: turning it on is one step more. */ first?: boolean }): Promise<Price> {
  return reading(async (network) => {
    const [quote, fair, veil] = await Promise.all([
      quoteOf({ account, from, to, pays }, network),
      // Test money has no market to compare with.
      network.name === 'testnet' ? null : fairPrice(from, to),
      network.name === 'testnet' && !from.issuer ? fetchPlatformFee('XLM', Number(formatUnits(pays))).catch(() => null) : null,
    ]);
    const [gets, kept] = [getsOf(quote), keptOf(quote, pays)];
    return {
      network: network.name,
      account,
      from,
      to,
      pays,
      gets,
      least: leastOf(quote),
      at: Date.now(),
      ...lossOf({ from, pays }, gets, fair),
      // The network is paid for each step: the swap, turning the coin on, and Veil's own fee.
      fee: network.name === 'testnet' ? `${formatUnits(BigInt(inclusionFee()) * BigInt(1 + (first ? 1 : 0) + (veil ? 1 : 0)))} XLM` : 'Usually less than 0.02 XLM',
      exchangeFee: !quote.rawQuote ? null : kept > 0n ? `${formatUnits(kept)} ${from.code}, in the price` : 'In the price',
      kept,
      veilFee: veil,
      first,
      raw: quote.rawQuote ? quote : null,
    };
  });
}

const WAITING = 'Your last swap is not confirmed yet, so nothing more was swapped. Wait until Veil knows what became of it.';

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

const accountOf = async (address: string, horizonUrl: string) => (await new Horizon.Server(horizonUrl).loadAccount(address)) as unknown as HorizonAccount;

/** Whether `to` has to be turned on. Throws when there is not enough for that and for the swap after it. */
async function isNew({ account, from, to, pays }: Price, horizonUrl: string): Promise<boolean> {
  if (!to.issuer) return false;
  const now = await accountOf(account, horizonUrl);
  const lineOf = ({ code, issuer }: SwapAsset) => now.balances?.find((one) => one.asset_code === code && one.asset_issuer === issuer);
  if (lineOf(to)) return false;
  const needs = xlmNeeded(true) + (from.issuer ? 0n : pays);
  if (freeXlm(now) < needs) throw new Error(`${to.code} is new to your account, so this swap needs ${formatUnits(needs)} XLM. You have less than that free, so nothing was sent.`);
  const paid = lineOf(from);
  if (from.issuer && balanceUnits(paid?.balance) - balanceUnits(paid?.selling_liabilities) < pays) throw new Error(`You do not have ${formatUnits(pays)} ${from.code} any more, so nothing was sent.`);
  return true;
}

/**
 * The router's quote to build from: the one that was shown, or a new one that keeps what was shown as the least.
 * Before a coin is turned on it is always a new one, so that this is not done for a price that is gone.
 */
async function quoteToBuild(price: Price, network: VeilNetwork, first: boolean): Promise<QuoteResponse> {
  const { from, to, pays, least, kept, raw } = price;
  if (raw?.rawQuote && !first && Date.now() <= raw.ttl) return raw.rawQuote;
  const ask = (slippageBps: number) =>
    quoteOf(price, network, slippageBps).catch((no: Error) => {
      throw new Error(`${no.message} Nothing was sent.`);
    });
  // Half a percent below a new price can be less than what was shown. So it is given only the room that is left above that.
  const [fresh, fair] = await Promise.all([ask(SLIPPAGE_BPS), fairPrice(from, to)]);
  const gets = getsOf(fresh);
  const room = gets > least ? Number(((gets - least) * 10_000n) / gets) : 0;
  if (room < 1 || lossOf(price, gets, fair).refuse) throw new PriceMoved();
  const quote = room >= SLIPPAGE_BPS ? fresh : await ask(room);
  if (leastOf(quote) + 1n < least || keptOf(quote, pays) > kept + 1n) throw new PriceMoved();
  return quote.rawQuote!;
}

/** Turns `to` on. A lost answer is put in words here: what the screen waits for, when one gets lost, is the swap. */
async function turnOn(secret: string, to: SwapAsset): Promise<void> {
  await ensureSwapOutTrustline(secret, to).catch((error) => {
    throw error instanceof UnconfirmedTransactionError ? new Error(`Stellar did not answer in time, so nothing was swapped. ${to.code} may be turned on now. Then ${formatUnits(LINE_RESERVE)} XLM of yours is set aside for it. Try again in a moment.`) : error;
  });
}

/** A contract's fee is known only now, and it is taken before any XLM that is paid. Throws when that is more than there is. */
async function checkRoomFor(tx: Transaction, { account, from, pays }: Price, horizonUrl: string): Promise<void> {
  if (tx.operations[0].type !== 'invokeHostFunction') return;
  const fee = BigInt(tx.fee);
  // No answer is no reason to stop here: what the network cannot take, it does not take.
  const now = await withTimeLimit(accountOf(account, horizonUrl), LOOK_LIMIT_MS).catch(() => null);
  if (now && fee + (from.issuer ? 0n : pays) > freeXlm(now)) throw new Error(`The network asks for up to ${formatUnits(fee)} XLM to make this swap. ${from.issuer ? 'Add' : 'Leave'} a little more XLM for it, then try again. Nothing was sent.`);
}

/** What `error` came to when the price had moved, in words. Null when it was something else. */
function howItMoved(error: unknown): string | null {
  const { message, response } = (error ?? {}) as { message?: string; response?: { data?: { extras?: { result_codes?: { operations?: string[] } } } } };
  if (response?.data?.extras?.result_codes?.operations?.includes('op_under_dest_min')) return 'The price moved on the way, so it did not go through. Only the network fee was taken.';
  const code = /Error\(Contract, #(\d+)\)/.exec(message ?? '')?.[1];
  return error instanceof PriceMoved || UNDER_LEAST.includes(Number(code)) ? PRICE_MOVED : null;
}

/** Puts the price of now in the place of the one that has moved, and says what to do. */
async function showNew(price: Price, moved: (now: Price) => void): Promise<string> {
  const now = await readPrice(price).catch(() => null);
  if (!now) return 'Try again in a moment.';
  moved(now);
  return `This is the new price now.${now.refuse ? '' : ' Press again to swap at it.'}`;
}

/**
 * Swaps what was shown, once. The value is what came back, or null when the network did not say.
 * `moved` is given the price of now when what was shown does not hold any more: show that one.
 */
export function swap(price: Price, told: Told<bigint | null>, moved: (now: Price) => void = () => {}): Promise<Ended<bigint | null>> {
  const { network: name, account, from, to, pays, kept, least } = price;
  let turnedOn = false;
  const words = (error: unknown) => {
    const why = say(error);
    // What ends in a refusal has swapped nothing, whoever refused it.
    const all = /nothing (more )?(was|moved)|did not go through/i.test(why) ? why : `${why} Nothing was swapped.`;
    return turnedOn ? `${all.replace(/(n)othing was sent/gi, '$1othing was swapped')} ${turnedOnFor(to)}` : all;
  };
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
    const network = await ready();
    try {
      let hash: string;
      if (name === 'testnet') {
        hash = await sdexSwap({ signerSecret: secret, from, amountIn: formatUnits(pays), to, slippageBps: SLIPPAGE_BPS, least: formatUnits(least), veilFee: price.veilFee, onSending });
      } else {
        const first = await isNew(price, network.horizonUrl);
        const quote = await quoteToBuild(price, network, first);
        if (first) {
          // The router builds nothing for an account that cannot hold the coin. All that can be known before is known now.
          await turnOn(secret, to);
          turnedOn = true;
        }
        hash = await signAndSubmitSorobanXdr({
          xdr: await buildSoroswapSwapXdr(quote, account),
          signerSecret: secret,
          rpcUrl: network.rpcUrl,
          networkPassphrase: network.networkPassphrase,
          horizonUrl: network.horizonUrl,
          check: async (tx) => {
            checkSwap(tx, { account, paid: classicAsset(from), pays, kept, got: classicAsset(to), least, networkPassphrase: network.networkPassphrase });
            await checkRoomFor(tx, price, network.horizonUrl);
          },
          onSending,
        });
      }
      const value = await gotFrom(hash, price, network.horizonUrl);
      // Not before that: until the page tells of it, only this says that it went through.
      forgetTrade(name, account, hash, 'swap');
      return { hash, value };
    } catch (error) {
      if (error instanceof UnconfirmedTransactionError) throw error;
      const out = sent as { hash: string; until: number | null } | null;
      if (out) {
        const status = (error as { response?: { status?: number } } | null)?.response?.status;
        // On testnet, whatever is not an answer of the exchange's own is a lost one. The other way says so itself.
        if (name === 'testnet' && !(typeof status === 'number' && status >= 400 && status < 500 && status !== 408)) throw new UnconfirmedTransactionError('', out.hash, out.until);
        forgetTrade(name, account, out.hash, 'swap');
      }
      const how = howItMoved(error);
      throw how ? new Error(`${how} ${await showNew({ ...price, first: price.first && !turnedOn }, moved)}`) : error;
    }
  }, words);
}

/** Something that was paid, as Horizon has it. */
interface Paid {
  to?: string;
  amount?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
}
type Step = Paid & { type?: string; /** What a contract moved. */ asset_balance_changes?: Paid[] };

/** What came back to the account, from the ledger. Horizon can be some seconds behind, so it is asked more than once. */
async function gotFrom(hash: string, { account, to }: Price, horizonUrl: string): Promise<bigint | null> {
  const ask = async (times: number): Promise<bigint | null> => {
    try {
      const { records } = await new Horizon.Server(horizonUrl).operations().forTransaction(hash).call();
      const paid = (records as unknown as Step[]).flatMap((step) => (step.type?.startsWith('path_payment') ? [step] : (step.asset_balance_changes ?? [])));
      const mine = paid.filter((one) => one.to === account && (to.issuer ? one.asset_code === to.code && one.asset_issuer === to.issuer : one.asset_type === 'native'));
      return mine.reduce((all, one) => all + balanceUnits(one.amount), 0n) || null;
    } catch {
      if (times <= 1) return null;
      await new Promise((ok) => setTimeout(ok, 1_500));
      return ask(times - 1);
    }
  };
  return withTimeLimit(ask(5), LOOK_LIMIT_MS).catch(() => null);
}
