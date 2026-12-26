/**
 * Asks about the cash-outs that are not over, while the app is closed, and tells the
 * person what became known: that the bank was told to pay, that the naira are in the account, that the USDC is on its
 * way back or is back, or that it failed. What is read is written down first, so the
 * same news is told once.
 */
import { cashOutStand, type CashOutStand } from './cashOutOrderState';
import { getNairaOrders, isNairaOrderAsked, recheckPendingNairaOrders, wentIn } from './nairaOrders';
import { fireCashOutNotification, NOTIFICATION_ROUTE, type CashOutNews } from './notifications';
import { activeOrder } from './offramp';

const NEWS: Partial<Record<CashOutStand, CashOutNews>> = { sent: 'sent', paid: 'paid', returning: 'returning', returned: 'returned', failed: 'failed', cancelled: 'failed', expired: 'failed' };

/** How many notifications it posted. */
export async function checkCashOuts(): Promise<number> {
  const before = new Map((await getNairaOrders('cashout')).filter((order) => isNairaOrderAsked(order)).map((order) => [order.orderId, cashOutStand(order.status)]));
  if (!before.size) return 0;
  const open = await activeOrder();
  let posted = 0;
  for (const order of await recheckPendingNairaOrders()) {
    const was = order.kind === 'cashout' ? before.get(order.orderId) : undefined;
    const stand = cashOutStand(order.status);
    const news = NEWS[stand];
    // One that nobody paid ends without a word: nothing left anywhere.
    if (!was || was === stand || !news || !wentIn(order)) continue;
    try {
      // The page shows the order it keeps. Any other stands in Activity.
      await fireCashOutNotification(news, open?.id === order.orderId ? '/cash-out' : NOTIFICATION_ROUTE);
      posted++;
    } catch {
      // This one is skipped; Activity still says how it stands.
    }
  }
  return posted;
}
