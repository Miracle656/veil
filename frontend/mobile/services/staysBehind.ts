/**
 * What the spending account owns that no payment can carry to another account: money
 * lent out, an open position, a share in a Soroswap pool, money that waits in a link, and deposit addresses that pay it. A wallet that moved to
 * another spending account would lose sight of them, so it asks here first, as it asks
 * for collectibles (lib/feePayerHoldings.ts). Stellar's own pool shares and open offers are on the
 * account itself, and the move looks at those (lib/feePayerMove.ts).
 */
import { holdsSoroswapShares } from '../lib/soroswapLpPositions';
import { keptDeposits } from './deposits';
import { readLentBefore } from './lentBefore';
import { linksWait } from './moneyLink';
import { closed } from './open';
import { readTrader } from './perps';
import { ready, spendingAccount } from './read';
import { readYield } from './yield';

/** 'not-read': something did not answer. That is no "nothing": the move is not made then either. */
export type StaysBehind = 'lent-out' | 'open-position' | 'soroswap-shares' | 'deposit-addresses' | 'money-links' | 'not-read';

export async function whatStaysBehind(): Promise<StaysBehind | null> {
  try {
    const { name } = await ready();
    const account = await spendingAccount();
    const [lending, before, trader, deposits, pooled, waits] = await Promise.all([
      readYield(),
      readLentBefore(),
      closed('perps', name) ? null : readTrader(),
      keptDeposits(),
      account ? holdsSoroswapShares(account) : false,
      account ? linksWait(name, account) : false,
    ]);
    if (lending.places.some(({ held }) => (held ?? 0n) > 0n) || lending.half || before.lent.some(({ owner }) => !owner)) return 'lent-out';
    if (trader && (trader.positions.length > 0 || trader.waiting)) return 'open-position';
    if (pooled) return 'soroswap-shares';
    if (waits) return 'money-links';
    if (deposits && deposits.addresses.length > 0) return 'deposit-addresses';
    return lending.places.some(({ held }) => held === null) || before.unread.length > 0 || (trader?.unread.length ?? 0) > 0 ? 'not-read' : null;
  } catch {
    return 'not-read';
  }
}
