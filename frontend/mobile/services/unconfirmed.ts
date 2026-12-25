/**
 * The last transaction of a kind that was sent and not confirmed, kept on this phone
 * from just before it is sent. Pools, Yield and deposit addresses have their own
 * (shared/lib); this is for perps, swaps, and what airtime and cash out pay. While there is one, no other is sent: a second
 * try could go in twice.
 */
import { Horizon } from '@stellar/stellar-sdk';

import type { VeilNetworkName } from '../lib/network';
import { outcomeOf } from '../shared/lib/depositsPaid';
import { isHorizonNotFound } from '../shared/lib/horizonError';
import { NETWORKS } from '../shared/lib/network';
import { localStorage } from '../shared/lib/onPhone';
import { LOOK_LIMIT_MS, withTimeLimit } from '../shared/lib/txUnconfirmed';

export type Kind = 'perps' | 'swap' | 'airtime' | 'cashout';

export interface SentTrade {
  hash: string;
  /** The last moment it can go through, in Unix seconds. Null when that is not known. */
  until: number | null;
  /** What it was, in words: "Open a 5x long on BTC-USD". For airtime and cash out, the order's number. */
  what: string;
}

/** For how long one without a last moment is asked about. */
const FORGET_AFTER_SECONDS = 3_600;

const keyOf = (network: VeilNetworkName, account: string, kind: Kind) => `veil_${kind}_sent:${network}:${account}`;

export function sentTrade(network: VeilNetworkName, account: string, kind: Kind = 'perps'): SentTrade | null {
  try {
    const { hash, until, what } = (JSON.parse(localStorage.getItem(keyOf(network, account, kind)) ?? 'null') ?? {}) as Record<string, unknown>;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) || typeof what !== 'string') return null;
    return { hash, until: typeof until === 'number' ? until : null, what };
  } catch {
    return null;
  }
}

/** Throws when the phone does not keep it: then it is not sent either. */
export function keepTrade(network: VeilNetworkName, account: string, trade: SentTrade, kind: Kind = 'perps'): void {
  localStorage.setItem(keyOf(network, account, kind), JSON.stringify(trade));
}

export function forgetTrade(network: VeilNetworkName, account: string, hash: string, kind: Kind = 'perps'): void {
  if (sentTrade(network, account, kind)?.hash === hash) localStorage.removeItem(keyOf(network, account, kind));
}

/** What became of it. Null while that cannot be said. */
export const tradeOutcome = (network: VeilNetworkName, trade: SentTrade): Promise<Became | null> =>
  whatBecame(network, trade.hash, trade.until ?? Math.floor(Date.now() / 1000) + FORGET_AFTER_SECONDS);

export type Became = 'went-through' | 'did-not';

/**
 * What became of any transaction that nobody confirmed. The nodes forget one after some
 * days, so what they do not know, once its time is over, is looked up at Horizon as
 * well. Null while it cannot be said.
 */
export async function whatBecame(network: VeilNetworkName, hash: string, until: number): Promise<Became | null> {
  const outcome = await outcomeOf(network, hash, until);
  if (outcome !== 'too late') return outcome === null ? null : outcome === 'paid' ? 'went-through' : 'did-not';
  try {
    const { successful } = await withTimeLimit(new Horizon.Server(NETWORKS[network].horizonUrl).transactions().transaction(hash).call(), LOOK_LIMIT_MS);
    return successful ? 'went-through' : 'did-not';
  } catch (error) {
    return isHorizonNotFound(error) ? 'did-not' : null;
  }
}
