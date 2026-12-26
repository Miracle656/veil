import { useEffect, useState } from 'react';

import type { TxRecord } from '../../lib/activityFeed';
import type { Names } from '../../lib/activityWords';
import { getBillOrder, isBillOrderAsked, recheckPendingBillOrders } from '../../lib/billOrders';
import { getNairaOrder, isNairaOrderAsked, recheckPendingNairaOrders } from '../../lib/nairaOrders';
import { isBill, type KeptOrder } from '../../lib/nairaWords';

/**
 * The order that a payment belongs to, when this phone wrote it down. While its receipt is
 * open, the server is asked once how it stands; without an answer the last word stays.
 */
export function useOrder(tx: TxRecord | null, names: Names, open: boolean): KeptOrder | undefined {
  const known = tx?.hash ? names.orders.get(tx.hash) : undefined;
  const [fresh, setFresh] = useState<KeptOrder | null>(null);
  useEffect(() => {
    if (!open || !known) return;
    if (!(isBill(known) ? isBillOrderAsked(known) : isNairaOrderAsked(known))) return;
    let here = true;
    const ask = async () => {
      if (isBill(known)) await recheckPendingBillOrders();
      else await recheckPendingNairaOrders();
      const now = isBill(known) ? await getBillOrder(known.orderId) : await getNairaOrder(known.kind, known.orderId);
      if (here && now) setFresh(now);
    };
    void ask().catch(() => undefined);
    return () => {
      here = false;
    };
  }, [open, known]);
  return fresh && known && fresh.orderId === known.orderId ? fresh : known;
}
