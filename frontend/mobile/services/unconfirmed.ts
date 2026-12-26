/**
 * The last transaction of a kind that was sent and not confirmed, kept on this phone
 * from just before it is sent. Pools, Yield and deposit addresses have their own
 * (shared/lib); this is for perps, swaps, and what airtime, cash out and a Veil name are paid with. While there is one, no other is sent: a second
 * try could go in twice.
 */
import type { VeilNetworkName } from '../lib/network';
import { localStorage } from '../shared/lib/onPhone';
import { whatBecame, type Became } from '../shared/lib/unconfirmed';

export { whatBecame, type Became };

export type Kind = 'perps' | 'swap' | 'airtime' | 'cashout' | 'name';

export interface SentTrade {
  hash: string;
  /** The last moment it can go through, in Unix seconds. Null when that is not known. */
  until: number | null;
  /** What it was, in words: "Open a 5x long on BTC-USD". For airtime and cash out, the order's number. For a Veil name, the name. */
  what: string;
  /** For an order in naira: the Veil fee that was signed with it, in whole units. */
  fee?: string;
}

/** For how long one without a last moment is asked about. */
const FORGET_AFTER_SECONDS = 3_600;

const keyOf = (network: VeilNetworkName, account: string, kind: Kind) => `veil_${kind}_sent:${network}:${account}`;

export function sentTrade(network: VeilNetworkName, account: string, kind: Kind = 'perps'): SentTrade | null {
  try {
    const { hash, until, what, fee } = (JSON.parse(localStorage.getItem(keyOf(network, account, kind)) ?? 'null') ?? {}) as Record<string, unknown>;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) || typeof what !== 'string') return null;
    return { hash, until: typeof until === 'number' ? until : null, what, ...(typeof fee === 'string' && { fee }) };
  } catch {
    return null;
  }
}

/** One that names no last moment gets one here, so that it is not asked about for ever. Throws when the phone does not keep it: then it is not sent either. */
export function keepTrade(network: VeilNetworkName, account: string, trade: SentTrade, kind: Kind = 'perps'): void {
  localStorage.setItem(keyOf(network, account, kind), JSON.stringify({ ...trade, until: trade.until ?? Math.floor(Date.now() / 1000) + FORGET_AFTER_SECONDS }));
}

export function forgetTrade(network: VeilNetworkName, account: string, hash: string, kind: Kind = 'perps'): void {
  if (sentTrade(network, account, kind)?.hash === hash) localStorage.removeItem(keyOf(network, account, kind));
}

/** What became of it. Null while that cannot be said. */
export const tradeOutcome = (network: VeilNetworkName, trade: SentTrade): Promise<Became | null> =>
  whatBecame(network, trade.hash, trade.until ?? Math.floor(Date.now() / 1000) + FORGET_AFTER_SECONDS);
