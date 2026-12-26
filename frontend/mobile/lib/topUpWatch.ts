/**
 * Asks about the airtime that was paid and is not over, while the app is closed, and tells
 * the person what became known. What is read is written down first, so the same news is
 * told once. Cash-outs have their own (lib/cashOutWatch.ts).
 */
import { getBillOrders, isBillOrderAsked, recheckPendingBillOrders, type PersistedBillOrder } from './billOrders';
import { fireTopUpNotification, type TopUpNews } from './notifications';
import { purchaseStand } from './orderStand';

const watched = (order: PersistedBillOrder) => order.category === 'airtime' && !!order.txHash && isBillOrderAsked(order);

/** How many notifications it posted. */
export async function checkTopUps(): Promise<number> {
  const before = new Map((await getBillOrders()).filter(watched).map((order) => [order.orderId, purchaseStand(order.status)]));
  if (!before.size) return 0;
  let posted = 0;
  for (const order of await recheckPendingBillOrders()) {
    const was = before.get(order.orderId);
    const stand = purchaseStand(order.status);
    if (!was || was === stand || !['done', 'returning', 'returned', 'failed'].includes(stand)) continue;
    try {
      await fireTopUpNotification(stand as TopUpNews);
      posted++;
    } catch {
      // This one is skipped; Activity still says how it stands.
    }
  }
  return posted;
}
