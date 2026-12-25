import { useCallback, useEffect, useState } from 'react';

import { keptDeposits, looksEvery, readDepositsNow, type DepositsNow } from '../../services/deposits';
import { useRead } from '../../services/useRead';

/**
 * The list of "Who paid?": at once as this phone knows it, then as the network does,
 * again and again while it is on screen. `refresh` after the list was changed here.
 */
export function useDeposits(open: boolean): { now: DepositsNow | null; refresh: () => Promise<void> } {
  const [now, setNow] = useState<DepositsNow | null>(null);
  const [every, setEvery] = useState<number>();
  const read = useRead(open ? readDepositsNow : null, { every });
  useEffect(() => {
    if (!open) return;
    let here = true;
    void keptDeposits().then((kept) => here && setNow((was) => was ?? kept)).catch(() => undefined);
    void looksEvery().then((ms) => here && setEvery(ms)).catch(() => undefined);
    return () => {
      here = false;
    };
  }, [open]);
  const value = read.is === 'ready' ? read.value : null;
  // A look that failed says so, and what was there stays.
  const lost = read.is === 'failed' || (read.is === 'ready' && read.trouble !== null);
  useEffect(() => {
    if (value) setNow(value);
  }, [value]);
  useEffect(() => {
    if (lost) setNow((was) => was && { ...was, look: 'failed' });
  }, [lost]);
  const { again } = read;
  const refresh = useCallback(async () => {
    const kept = await keptDeposits().catch(() => null);
    if (kept) setNow(kept);
    // The look that is under way began with the old list.
    again();
  }, [again]);
  return { now, refresh };
}
