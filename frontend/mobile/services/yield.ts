/**
 * Yield, for the screens: lending the spending account's USDC in the places Veil
 * lists. Testnet has two Blend pools and a DeFindex vault; mainnet one pool, and an
 * old one that is only to take money out of. In the app money goes in on testnet
 * (services/open.ts). Taking out works on both.
 */
import { readVenueLabels, type PlaceLabel } from '../shared/lib/yield/labels';
import { depositProblem, feeWords, gettingItBack, inAYear, withdrawalWords, xlmNeeded } from '../shared/lib/yield/lend';
import { lookUpMove as lookUp, type LookedUp } from '../shared/lib/yield/lookUp';
import {
  finishMove as finish,
  moveAll,
  putIn as putInto,
  readFee as feeFor,
  takeOutAll,
  type MoveResult,
  type PutInResult,
  type TakeOutResult,
  type YieldPlace,
} from '../shared/lib/yield/move';
import { depositLimits } from '../shared/lib/yield/open';
import { depositRefusal } from '../shared/lib/yield/places';
import { readSpendingFunds, type SpendingFunds } from '../shared/lib/yield/spending';
import { DEFAULT_XLM_IN, getBlendTestUsdc, minimumOut, quoteTestUsdc, swapErrorMessage, type TestUsdcBought } from '../shared/lib/yield/testUsdc';
import { forgetHalfMove, halfMoveOf, type HalfMove } from '../shared/lib/yield/unfinished';
import { formatUnits, parseUnits } from '../shared/lib/yield/units';
import { formatAmount, rateNote, readYieldGroup, type YieldVenue } from '../shared/lib/yield/venues';
import { act, linkTo, type Ended, type Ticket, type Told } from './act';
import { closed, mustBeOpen } from './open';
import { reading, readingAndKeeping, spendingAccount } from './read';
import { say } from './say';

export { feeWords, formatAmount, formatUnits, inAYear, rateNote };
export type { HalfMove, LookedUp, PlaceLabel, SpendingFunds, YieldPlace, YieldVenue };

/** One place to lend, with the person's money in it. */
export interface PlaceNow {
  place: YieldPlace;
  name: string;
  /** Everything read of it. `venue.figures` is null when it could not be read; `unread` then says so. */
  venue: YieldVenue;
  /** Estimated for a year: 0.0511 is 5.11%. Null when it could not be read. Never call it a promise. */
  rate: number | null;
  /** The person's money there, interest included, in units. Null when not known. */
  held: bigint | null;
  /** Why nothing can be put in now, or null. */
  closed: string | null;
  /** How soon money can come back out, in sentences. For a pool. */
  back: string[];
}

export interface YieldNow {
  network: Ticket['network'];
  /** Null when there is no wallet on this phone for this network. */
  account: string | null;
  /** "USDC" on mainnet, "USDC (Blend test)" on testnet. */
  coin: string;
  /** Highest rate first, then any that could not be read. */
  places: PlaceNow[];
  /** What the account has to put in. Null while it is not on the network. Undefined when it could not be read. */
  funds: SpendingFunds | null | undefined;
  /** A move that stopped half way. Show it first: until it is finished or left, no other starts. */
  half: HalfMove | null;
  /** What every rate is, in a sentence or two. */
  note: string;
}

export function readYield(): Promise<YieldNow> {
  return reading(async (network) => {
    const account = await spendingAccount();
    const [group, funds] = await Promise.all([
      readYieldGroup(account, network),
      account ? readSpendingFunds(account).catch(() => undefined) : null,
    ]);
    const shut = closed('yield-put-in', network.name);
    const places = group.venues.map((venue): PlaceNow => ({
      place: { kind: venue.kind, id: venue.id, asset: venue.asset },
      name: venue.name,
      venue,
      rate: venue.figures?.rate ?? null,
      held: venue.figures?.held ?? null,
      closed: shut ?? whyShut(venue),
      back: venue.kind === 'pool' ? gettingItBack(venue.figures) : [],
    }));
    return {
      network: network.name,
      account,
      coin: group.label,
      places,
      funds,
      half: account ? halfMoveOf(account, network.name) : null,
      note: rateNote(network.name),
    };
  });
}

function whyShut(venue: YieldVenue): string | null {
  if (venue.takeOutOnly) return `Veil no longer puts money into ${venue.name}. You can take money out of it, or move it.`;
  if (!venue.figures) return venue.unread ?? 'This place could not be read just now.';
  return venue.kind === 'pool' ? depositRefusal(venue.status) : null;
}

/**
 * How Veil knows: every label on a place, each with what was read, the command to
 * read it again, and the sources. It takes some seconds. Null for a place that is
 * not on this network's list.
 */
export const readHowVeilKnows = (place: Pick<YieldPlace, 'kind' | 'id'>): Promise<PlaceLabel[] | null> =>
  reading((network) => readVenueLabels(place, network));

export interface LendQuote extends Ticket {
  place: YieldPlace;
  name: string;
  /** What goes in, in units. */
  amount: bigint;
  /** What it would earn in a year at today's rate, in units. Null when the rate could not be read. */
  year: bigint | null;
}

/** Whether `typed` can be put in, and what it would earn. Asks no network. */
export function quotePutIn(args: { now: PlaceNow; all: YieldNow; typed: string }): { ok: true; quote: LendQuote } | { ok: false; why: string } {
  const { now, all, typed } = args;
  const no = (why: string) => ({ ok: false as const, why });
  if (now.closed) return no(now.closed);
  if (!all.account) return no('Open or make a wallet first.');
  if (all.funds === undefined) return no('Your spending account could not be read just now. Try again in a moment.');
  if (all.half) return no('Finish the move that stopped first, or leave it.');
  const amount = parseUnits(typed);
  if (amount === null) return no('Enter an amount, with up to 7 decimals.');
  const has = all.funds?.usdc ?? 0n;
  const limits = depositLimits(all.network);
  const problem = limits && depositProblem(typed, has, limits);
  if (problem) return no(problem);
  if (amount > has) return no(`Your spending account holds ${formatUnits(has)} ${all.coin}.`);
  return {
    ok: true,
    quote: { network: all.network, account: all.account, place: now.place, name: now.name, amount, year: now.rate === null ? null : inAYear(amount, now.rate) },
  };
}

/** The most one transaction costs now, in stroops, simulated: putting `amount` in, or taking out all of it (null). Throws when it cannot be. */
export const readFee = (action: 'put' | 'out', place: YieldPlace, account: string, amount: bigint | null): Promise<bigint> =>
  reading(() => feeFor(action, place, account, amount));

/** What taking out does and costs, in sentences, before its button. */
export const takeOutWords = (funds: SpendingFunds | null | undefined, fee?: bigint): string[] => withdrawalWords(funds, fee);
/** What putting in or moving needs in XLM, and whether the account has less. */
export const xlmWords = (action: 'put' | 'move', funds: SpendingFunds | null | undefined, fee?: bigint) => xlmNeeded(action, fee, funds);

/** Puts in what was quoted. */
export function putIn(quote: LendQuote, told: Told<PutInResult>): Promise<Ended<PutInResult>> {
  return act(quote, told, async () => {
    mustBeOpen('yield-put-in', quote.network);
    const value = await putInto(quote.place, quote.amount);
    return { hash: value.hash, value };
  });
}

/** Takes everything out of a place, back to the spending account. Works on both networks. `value.left`: what the pool could not pay now. */
export function takeOut(ticket: Ticket, place: YieldPlace, told: Told<TakeOutResult>): Promise<Ended<TakeOutResult>> {
  return act({ network: ticket.network, account: ticket.account }, told, async () => {
    const value = await takeOutAll(place);
    return { hash: value.hash, value };
  });
}

/** A move that ended with the money in the spending account: it came out of the first place and did not go into the second. */
export interface Half {
  is: 'half';
  message: string;
  /** Finish it (finishMove) or leave it (leaveMove). When `half.sent` or `half.first` is set, ask first (lookUpMove). */
  half: HalfMove | null;
}
type Moved = Extract<MoveResult, { status: 'moved' }>;

/** Moves everything from one place to another: one passkey, two transactions. */
export async function move(ticket: Ticket, from: YieldPlace, to: YieldPlace, told: (doing: Parameters<Told<Moved>>[0] | Half) => void): Promise<Ended<Moved> | Half> {
  const { network, account } = ticket;
  let stopped: Exclude<MoveResult, Moved> | null = null;
  const tell = (doing: Parameters<Told<Moved>>[0]) => {
    // How it stopped is said below, in its own way.
    if (doing.is !== 'refused' || !stopped) told(doing);
  };
  const ended = await act<Moved>({ network, account }, tell, async () => {
    mustBeOpen('yield-put-in', network);
    const result = await moveAll(from, to);
    if (result.status === 'moved') return { hash: result.depositHash, value: result };
    stopped = result;
    throw new Error(result.error);
  });
  const how = stopped as Exclude<MoveResult, Moved> | null;
  if (!how || ended.is !== 'refused') return ended;
  const end: Ended<Moved> | Half =
    how.status === 'withdraw-failed'
      ? ended
      : how.status === 'withdraw-unconfirmed'
        ? { is: 'unknown', network, hash: how.sent.hash, link: linkTo(network, how.sent.hash), until: how.sent.validUntil, message: say(new Error(how.error)) }
        : {
            is: 'half',
            half: halfMoveOf(account, network),
            message: how.sent
              ? 'Your money came out of the first place. The network has not said yet whether it went into the second.'
              : 'Your money came out of the first place and is in your spending account. It did not go into the second.',
          };
  told(end);
  return end;
}

/** Puts in what a move took out. `amount` only when `half.amount` is null: then the person chooses it. */
export function finishMove(ticket: Ticket, half: HalfMove, amount: bigint | null, told: Told<PutInResult>): Promise<Ended<PutInResult>> {
  return act({ network: ticket.network, account: ticket.account }, told, async () => {
    mustBeOpen('yield-put-in', ticket.network);
    const value = await finish({ to: half.to, amount: half.amount }, amount ?? half.amount);
    return { hash: value.hash, value };
  });
}

/** Asks the network what became of a move that was not confirmed, and keeps the answer. Read everything again after. Null: nothing to ask. */
export const lookUpMove = (account: string): Promise<LookedUp | null> => readingAndKeeping(() => lookUp(account));

/**
 * Leaves the money of a stopped move in the spending account. Only for one that is
 * known to have stopped, or that the person has `looked` at themselves after the
 * network was asked and could not say (`outcome: 'unknown'`).
 */
export function leaveMove(ticket: Ticket, looked = false): boolean {
  const half = halfMoveOf(ticket.account, ticket.network);
  if (!looked && (half?.first || half?.sent)) return false;
  forgetHalfMove(ticket.account, ticket.network);
  return true;
}

/** Testnet: how much of Blend's test USDC some test XLM buys, and the least the swap may give. Null when there is no answer. */
export const quoteTestMoney = (xlm: bigint = DEFAULT_XLM_IN): Promise<{ usdc: bigint; least: bigint } | null> =>
  reading(async () => {
    const usdc = await quoteTestUsdc(xlm);
    return usdc === null ? null : { usdc, least: minimumOut(usdc) };
  });

/** Testnet: swaps test XLM for Blend's test USDC, never for less than `least`. */
export function getTestMoney(ticket: Ticket, args: { xlm?: bigint; least: bigint | null }, told: Told<TestUsdcBought>): Promise<Ended<TestUsdcBought>> {
  return act(
    { network: ticket.network, account: ticket.account },
    told,
    async () => {
      const value = await getBlendTestUsdc(args.xlm ?? DEFAULT_XLM_IN, args.least);
      return { hash: value.swapHash, value };
    },
    (error) => say(new Error(swapErrorMessage(error))),
  );
}

