/**
 * What is the person's in each DeFi tool, in a few words, for the strips on Home.
 * Only what was read: a strip whose tool did not answer says nothing.
 */
import { withRounding } from '../lib/poolRounding';
import { SOURCE_CHAINS } from '../shared/lib/cctpChains';
import { holdsUsdc } from './money';
import { reading, spendingAccount } from './read';
import type { LentBefore } from './lentBefore';
import type { Trader } from './perps';
import type { PoolsNow } from './pools';
import type { YieldNow } from './yield';

export const MOST_LEVERAGE = 'Up to 10x';
export const CHAINS = `${SOURCE_CHAINS.length} chains`;
/** With real money, the chains that are open there now. Nothing while that was not read. */
export const chainsFact = (open: string[] | null | undefined): string | undefined => (!open ? undefined : open.length === 1 ? `From ${open[0]}` : `From ${open.length} chains`);

/** "4.00", "1,234.50": rounded down to two decimals, because it is somebody's money. Less than a cent keeps its digits. */
export function money(units: bigint, trim = false): string {
  const minus = units < 0n ? '−' : '';
  const all = units < 0n ? -units : units;
  const whole = (all / 10_000_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = (all % 10_000_000n).toString().padStart(7, '0');
  if (all > 0n && all < 100_000n) return `${minus}0.${rest.replace(/0+$/, '')}`;
  const cents = rest.slice(0, 2);
  return `${minus}${whole}${trim && cents === '00' ? '' : `.${cents}`}`;
}

/** The gain or loss of what is open, together. No position: what one can do. Not all of it known: that something is open. */
export function perpsFact(trader: Trader | null | undefined): string {
  const open = trader?.positions ?? [];
  if (open.length === 0) return MOST_LEVERAGE;
  if (open.some(({ quote }) => !quote)) return `${open.length} open`;
  const gain = open.reduce((sum, { quote }) => sum + quote!.pnl, 0n);
  return `${gain < 0n ? '' : '+'}${money(gain)} USDC`;
}

/**
 * All that is lent, in every place that was read, and what was lent before in other
 * coins. Nothing when a place did not answer: the sum would be too small.
 */
export function yieldFact(now: YieldNow | undefined, before?: { lent: Pick<LentBefore, 'code' | 'held'>[]; unread: string[] }): string | undefined {
  if (!now || now.places.length === 0 || now.places.some(({ held }) => held === null)) return undefined;
  const sums = new Map<string, bigint>();
  const add = (code: string, units: bigint) => units > 0n && sums.set(code, (sums.get(code) ?? 0n) + units);
  now.places.forEach(({ held }) => add('USDC', held!));
  before?.lent.forEach(({ code, held }) => add(code, held));
  const all = [...sums];
  if (all.length === 0) return undefined;
  if (all.length > 2) return `${all.length} coins lent out`;
  return `${all.map(([code, units]) => `${money(units, all.length > 1)} ${code}`).join(' + ')} lent out`;
}

/** What the person's share of the pools would give back now. One pool: both tokens. More: how many. */
export function poolsFact(now: PoolsNow | undefined): string | undefined {
  const mine = (now?.pools ?? []).filter((pool) => pool.mine);
  if (mine.length === 0 || !now?.has) return undefined;
  if (mine.length > 1) return `In ${mine.length} pools`;
  const [{ mine: share, pool }] = mine;
  const { a, b } = withRounding(pool, share!.amounts);
  const sides = [
    { code: pool.a.token.name, units: a },
    { code: pool.b.token.name, units: b },
  ];
  return sides.map(({ code, units }) => `${money(units, true)} ${code.split(' ')[0]}`).join(' + ');
}

/** The USDC that the tools can use now: the spending account's. Null when it cannot hold USDC yet. */
export const readToUse = (): Promise<bigint | null> =>
  reading(async () => {
    const account = await spendingAccount();
    return account ? (await holdsUsdc(account)).usdc : null;
  });
