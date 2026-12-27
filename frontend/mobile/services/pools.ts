/**
 * Stellar's own liquidity pools, for the screens: seeing them, putting money in and
 * taking it out, on both networks and with the website's own checks. With real money
 * only pools of verified tokens are listed that hold enough, and nothing goes into one
 * whose price is away from the market's.
 */
import { inclusionFee } from '../shared/lib/fees';
import { readPoolAccount, type PoolAccount } from '../shared/lib/pools/account';
import {
  exactly,
  mostIn,
  pairFor,
  partOf,
  putInOutcome,
  showAmount,
  showLargeFiat,
  showPrice,
  showShare,
  takeOutOutcome,
  type Pair,
  type PutInOutcome,
} from '../shared/lib/pools/amounts';
import { closedToDeposits, putInProblem, takeOutProblem, toPutIn, xlmForPutIn, xlmForTakeOut, type XlmForTakeOut, type XlmNeeded } from '../shared/lib/pools/checks';
import {
  LEAST_IN_POOL_USD,
  keepHeld,
  listPools,
  pairName,
  poolPrice,
  poolsIn,
  readPools as readPoolsById,
  unsizedPools,
  verifiedPoolIds,
  worthAsking,
  type Pool,
  type PoolsRead,
  type Prices,
} from '../shared/lib/pools/list';
import { putIntoPool, takeOutOfPool } from '../shared/lib/pools/send';
import { forgetSentPoolTx, poolTxOutcome, sentPoolTx, type SentPoolTx } from '../shared/lib/pools/unconfirmed';
import { parseUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { closed, mustBeOpen } from './open';
import { reading, ready, spendingAccount } from './read';

export { LEAST_IN_POOL_USD, showAmount, showLargeFiat, showPrice, showShare };
export type { Pair, Pool, PoolAccount, SentPoolTx };

/** One pool, and what the person has in it. */
export interface PoolNow {
  id: string;
  /** "XLM and USDC". */
  name: string;
  pool: Pool;
  /** All it holds, in US dollars. Null when no price could be read. */
  sizeUsd: number | null;
  /** How many of the second token one of the first is worth in it. */
  price: number;
  /** What a swap pays the people in the pool: 0.003 is 0.30%. */
  fee: number;
  /** What the person has in it. Null for nothing, or while there is no wallet. */
  mine: { shares: bigint; amounts: Pair; /** 0 to 1. */ part: number } | null;
  /** Why nothing can be put in now, or null. Taking out is never closed. */
  closed: string | null;
  /** When it was read, in Unix milliseconds, if that was before: the person is in it, and it did not answer just now. Say so. */
  from: number | null;
}

export interface PoolsNow {
  network: Ticket['network'];
  /** Null when there is no wallet on this phone for this network. */
  account: string | null;
  /** What the account has to put in. Null with no wallet. Undefined when it could not be read: say so. */
  has: PoolAccount | null | undefined;
  /** Largest first. */
  pools: PoolNow[];
  /** How many could not be read, or have no price to be judged by. Say so when it is not 0. */
  unread: number;
  prices: Prices;
  /** A transaction that is not confirmed yet. Until settlePools says what became of it, nothing else is sent. */
  waiting: SentPoolTx | null;
}

/** On each network, what every pool said last, when all were asked, and the pools that the account `of` was in (`held`) when it last answered. */
const seen: Partial<Record<Ticket['network'], PoolsRead & { all: number; of: string | null; held: string[] }>> = {};
/** How long the rest are left alone: they were small, or not there, and can have come to hold enough since. */
const ALL_AGAIN_MS = 10 * 60_000;

/**
 * The pools of tokens Veil verifies, and any other that the person is in, so that they can take their money out.
 * The first time all are asked for. After that it is those on the page and those that did not answer.
 */
export function readPools(): Promise<PoolsNow> {
  return reading(async (network) => {
    mustBeOpen('pools', network.name);
    const account = await spendingAccount();
    const has = account ? await readPoolAccount(account, network).catch(() => undefined) : null;
    const before = seen[network.name];
    // An account that does not answer is taken to be in the pools that it was in.
    const held = has === undefined && before?.of === account ? before.held : Object.keys(has?.shares ?? {});
    const all = !before || Date.now() - before.all >= ALL_AGAIN_MS;
    const now = await readPoolsById([...(all ? verifiedPoolIds(network.name) : worthAsking(before, network.name)), ...held], network);
    const { answers, prices } = keepHeld(now, before, held);
    seen[network.name] = { answers: { ...before?.answers, ...answers }, prices: { ...before?.prices, ...prices }, all: all ? Date.now() : before.all, of: account, held };
    const found = poolsIn(answers, network.name);
    const pools = listPools(found, prices, held, network.name).map(({ pool, sizeUsd }): PoolNow => {
      const shares = has?.shares[pool.id] ?? 0n;
      const { at, old } = answers[pool.id];
      return {
        id: pool.id,
        name: pairName(pool),
        pool,
        sizeUsd,
        price: poolPrice(pool),
        fee: pool.feeBp / 10_000,
        mine: shares > 0n ? { shares, amounts: takeOutOutcome(pool, shares), part: Number(shares) / Number(pool.totalShares) } : null,
        closed: closed('pools-put-in', network.name) ?? closedToDeposits(pool, prices, network.name),
        from: old && at ? at : null,
      };
    });
    const unread = Object.values(answers).filter(({ status }) => status === 'error').length + unsizedPools(found, prices, held, network.name).length;
    return { network: network.name, account, has, pools, unread, prices, waiting: account ? sentPoolTx(account, network.name) : null };
  });
}

export interface PutInQuote extends Ticket {
  pool: Pool;
  /** The most that will be taken of each, in the pool's order. */
  most: Pair;
  /** What the network takes for it now, and the shares it gives. */
  outcome: PutInOutcome;
  /** "40 XLM and 4.4578 USDC". */
  words: string;
  /** Fees, and what the network locks while the person is in the pool. */
  xlm: XlmNeeded;
}

/** The most the person could put in, leaving XLM for fees and locks. */
export function mostToPutIn(now: PoolNow, pools: PoolsNow): Pair | null {
  return pools.has ? mostIn(now.pool, toPutIn(now.pool, pools.has, BigInt(inclusionFee()))) : null;
}

/** Both amounts from the one that was typed, or why it cannot go in. Asks no network. */
export function quotePutIn(args: { now: PoolNow; pools: PoolsNow; side: 'a' | 'b'; typed: string }): { ok: true; quote: PutInQuote } | { ok: false; why: string; most: Pair | null } {
  const { now, pools, side, typed } = args;
  const no = (why: string, most: Pair | null = null) => ({ ok: false as const, why, most });
  if (now.closed) return no(now.closed);
  if (!pools.account) return no('Open or make a wallet first.');
  if (!pools.has) return no('Your spending account could not be read just now. Try again in a moment.');
  if (pools.waiting) return no(WAITING);
  const units = parseUnits(typed);
  if (units === null) return no('Enter an amount, with up to 7 decimals.');
  const bid = BigInt(inclusionFee());
  const most = pairFor(now.pool, side, units, toPutIn(now.pool, pools.has, bid));
  const problem = putInProblem(now.pool, most, pools.has, bid);
  if (problem) return no(problem, most);
  const outcome = putInOutcome(now.pool, most);
  return {
    ok: true,
    quote: { network: pools.network, account: pools.account, pool: now.pool, most, outcome, words: exactly(now.pool, most), xlm: xlmForPutIn(now.pool, pools.has, bid) },
  };
}

export interface TakeOutQuote extends Ticket {
  pool: Pool;
  shares: bigint | 'all';
  /** What comes back, about: the network rounds down, and the price may move by half a percent. */
  back: Pair;
  words: string;
  /** The fee, and what becomes of the XLM the network locks for the pool. */
  xlm: XlmForTakeOut;
}

/** What a part of the person's share gives back, typed in percent ("50"), or why it cannot be taken out. */
export function quoteTakeOut(args: { now: PoolNow; pools: PoolsNow; percent: string }): { ok: true; quote: TakeOutQuote } | { ok: false; why: string } {
  const { now, pools, percent } = args;
  const no = (why: string) => ({ ok: false as const, why });
  if (!pools.account || !pools.has) return no('Your spending account could not be read just now. Try again in a moment.');
  if (pools.waiting) return no(WAITING);
  const all = pools.has.shares[now.id] ?? 0n;
  const shares = partOf(all, percent);
  if (shares === null) return no('Choose how much to take out, up to 100%.');
  const back = takeOutOutcome(now.pool, shares);
  const bid = BigInt(inclusionFee());
  const problem = takeOutProblem(shares, back, pools.has, now.id, bid);
  if (problem) return no(problem);
  return {
    ok: true,
    quote: { network: pools.network, account: pools.account, pool: now.pool, shares: shares === all ? 'all' : shares, back, words: exactly(now.pool, back), xlm: xlmForTakeOut(shares, pools.has, now.id, bid) },
  };
}

export const WAITING = 'Your last transaction is not confirmed yet. Wait for its answer before you send another.';

/** Puts in what was quoted. Refused, with nothing sent, when the pool's price has moved since. */
export function putIn(quote: PutInQuote, told: Told): Promise<Ended> {
  return act(quote, told, async () => {
    mustBeOpen('pools-put-in', quote.network);
    return { hash: await putIntoPool(quote.pool, quote.most), value: undefined };
  });
}

/** Takes out what was quoted. Works on both networks. Its value is a sentence for the end, when the XLM locked for the pool did not come back with everything else. */
export function takeOut(quote: TakeOutQuote, told: Told<string | null>): Promise<Ended<string | null>> {
  return act(quote, told, async () => {
    const { hash, stillLocked } = await takeOutOfPool(quote.pool, quote.shares);
    return { hash, value: stillLocked };
  });
}

/** Asks what became of the transaction that is `waiting`. 'not-yet': ask again in a few seconds. */
export async function settlePools(ticket: Ticket): Promise<'went-through' | 'did-not' | 'not-yet' | 'nothing'> {
  const network = await ready();
  if (network.name !== ticket.network) return 'nothing';
  const sent = sentPoolTx(ticket.account, ticket.network);
  if (!sent) return 'nothing';
  const outcome = await poolTxOutcome(sent, network);
  if (outcome !== 'went-through' && outcome !== 'did-not') return 'not-yet';
  forgetSentPoolTx(ticket.account, sent.hash, ticket.network);
  return outcome;
}
