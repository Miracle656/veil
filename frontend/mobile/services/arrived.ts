/**
 * Whether coins that were bought with naira are in the account they were bought for, by
 * the ledger itself. The server's last word says that they were sent.
 */
import { Horizon } from '@stellar/stellar-sdk';

import { getNairaOrder, getNairaOrders, updateNairaOrder, type PersistedNairaOrder } from '../lib/nairaOrders';
import { purchaseStand } from '../lib/orderStand';
import { isHorizonNotFound } from '../shared/lib/horizonError';
import { LOOK_LIMIT_MS, withTimeLimit } from '../shared/lib/txUnconfirmed';
import { settleOrder } from './orderPay';
import { ready } from './read';

type Came = { type: string; to?: string; account?: string; amount?: string; starting_balance?: string; asset_type?: string; asset_code?: string; transaction_hash?: string; created_at: string; transaction_successful?: boolean };

/** How far what comes in may be from what the order said: a payout follows what was paid. */
const NEAR = 0.1;
const NONE: ReadonlySet<string> = new Set();

/**
 * What came in for an order of about `amount` since `since` (Unix ms), or null: the first
 * that fits, but none of `others`, which belong to other orders. Rejects when the ledger did not answer.
 */
export async function arrivedFor(to: string, coin: 'xlm' | 'usdc', amount: number, since: number, others: ReadonlySet<string> = NONE): Promise<{ amount: number; at: number; hash?: string } | null> {
  const { horizonUrl } = await ready();
  let page;
  try {
    page = await withTimeLimit(new Horizon.Server(horizonUrl).payments().forAccount(to).order('desc').limit(50).call(), LOOK_LIMIT_MS);
  } catch (error) {
    if (isHorizonNotFound(error)) return null;
    throw error;
  }
  let found = null;
  for (const one of page.records as unknown as Came[]) {
    const at = new Date(one.created_at).getTime();
    // The clocks of two machines can differ by a little.
    if (at < since - 120_000 || one.transaction_successful === false || (one.transaction_hash && others.has(one.transaction_hash))) continue;
    const opened = one.type === 'create_account' && one.account === to && coin === 'xlm';
    const paid = one.to === to && (coin === 'xlm' ? one.asset_type === 'native' : one.asset_code === 'USDC');
    const got = Number(opened ? one.starting_balance : paid ? one.amount : NaN);
    if (got >= amount * (1 - NEAR) && got <= amount * (1 + NEAR)) found = { amount: got, at, ...(one.transaction_hash && { hash: one.transaction_hash }) };
  }
  return found;
}

/** What is known to belong to another purchase than this one. */
const takenBy = (orders: PersistedNairaOrder[], orderId?: string): Set<string> => new Set(orders.flatMap((one) => (one.txHash && one.orderId !== orderId ? [one.txHash] : [])));

/** As arrivedFor, for a purchase that this phone wrote down, and with the payment it finds written down beside it. */
export async function arrivedForOrder(orderId: string, to: string, coin: 'xlm' | 'usdc', amount: number, since: number): Promise<{ amount: number; at: number } | null> {
  const found = await arrivedFor(to, coin, amount, since, takenBy(await getNairaOrders('buy'), orderId));
  if (found?.hash) await updateNairaOrder('buy', orderId, { txHash: found.hash });
  return found && { amount: found.amount, at: found.at };
}

/** How long after a purchase its payment is still looked for: later it is no longer among the last ones. */
const LOOKED_FOR_MS = 14 * 24 * 60 * 60_000;

/** Writes a cash-out's payment down with it when nobody had confirmed it before the app was closed, so that Activity never says that it was not paid. */
async function noteCashOutPaid(): Promise<boolean> {
  const found = await settleOrder('cashout');
  if (found.is !== 'went-through' || (await getNairaOrder('cashout', found.orderId))?.txHash) return false;
  return !!(await updateNairaOrder('cashout', found.orderId, { txHash: found.hash }));
}

/**
 * Looks for the payment of a cash-out that was in doubt, and for the coins of purchases
 * that were delivered while nobody watched, so that Activity can say what each payment
 * was. Real money only: there is no test naira.
 */
export async function noteArrivals(to: string): Promise<boolean> {
  let any = await noteCashOutPaid().catch(() => false);
  const open = (await getNairaOrders('buy')).filter((one) => !one.txHash && one.amountCrypto && purchaseStand(one.status) === 'done' && Date.now() - one.time < LOOKED_FOR_MS);
  // The oldest first: each takes the first payment that fits it.
  for (const one of open.reverse()) {
    if (await arrivedForOrder(one.orderId, to, one.asset === 'usdc' ? 'usdc' : 'xlm', one.amountCrypto!, one.time).catch(() => null)) any = true;
  }
  return any;
}
