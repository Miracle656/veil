/**
 * Which payments are news: those that came after Veil first saw a wallet's payments on this phone.
 *
 * A wallet can be shown with a long past: after a switch between real and test money, after a
 * recovery, when older pages are read. None of that is told as if it had just come in. The line is
 * drawn once for each wallet of each network, in the ledger's own time, by the first whole page.
 */

import { movementKey, type TxRecord } from './activityFeed';
import { loadNotifiedMovements, notifiedMovements, notifiedSince, saveNotifiedMovements } from './notifiedMovements';

const DAY = 24 * 60 * 60;
/** How far the phone's clock may be ahead of the ledger's. */
const CLOCK_SLACK = 10 * 60;

/** A wallet on its network. */
export const walletOn = (network: string, address: string): string => `${network}|${address}`;

/** Whose payments the feed holds. */
let watched = '';

/** From now on the feed holds this wallet's payments. */
export function watchPayments(of: string): void {
  watched = of;
}

/** The ledger time after which a payment is news. Null while nothing is known of this wallet's past. */
export function newsSince(of = watched): number | null {
  return notifiedSince().get(of) ?? null;
}

/**
 * The newest whole page of a wallet's payments, before it goes into the feed. The first one draws
 * the line: at the newest payment that was told about already, or at the newest one there is.
 * Later the line follows a day behind, so that the list of what was told can stay short.
 */
export async function noteHistory(of: string, records: TxRecord[]): Promise<void> {
  await loadNotifiedMovements();
  const seen = notifiedMovements();
  const since = notifiedSince();
  const newest = (rows: TxRecord[]) => rows.reduce((last, { timestamp }) => Math.max(last, timestamp), 0);
  const told = newest(records.filter((one) => seen.has(movementKey(one))));
  const before = since.get(of);
  if (before === undefined) since.set(of, told || newest(records) || Math.floor(Date.now() / 1000) - CLOCK_SLACK);
  else if (told - DAY > before) since.set(of, told - DAY);
  else return;
  await saveNotifiedMovements();
}
