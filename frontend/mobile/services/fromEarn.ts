/**
 * Whether somebody still has money where the old Earn tab put it. That tab is gone, and
 * Yield, in DeFi, shows it now; somebody who only uses Basic would never learn that.
 * Asked until the answer is a clear no, and then no more: the pools are a lot to read.
 */
import { localStorage } from '../shared/lib/onPhone';
import { readLentBefore } from './lentBefore';
import { ready, spendingAccount } from './read';
import { readYield } from './yield';

export async function moneyFromEarn(): Promise<boolean> {
  const { name } = await ready();
  const account = await spendingAccount();
  if (!account) return false;
  const key = `veil_from_earn:${name}:${account}`;
  if (localStorage.getItem(key) === 'none') return false;
  const [before, now] = await Promise.all([readLentBefore(), readYield()]);
  const old = now.places.filter(({ venue }) => venue.takeOutOnly);
  if (before.lent.length > 0 || old.some(({ held }) => (held ?? 0n) > 0n)) return true;
  // What did not answer is no answer: it is asked again when the app opens next.
  if (before.unread.length === 0 && old.every(({ held }) => held !== null)) localStorage.setItem(key, 'none');
  return false;
}
