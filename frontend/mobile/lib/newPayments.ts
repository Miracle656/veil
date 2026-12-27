/**
 * Which payments are news: those that came after Veil first saw a wallet's payments on this phone.
 * A transaction is told once.
 *
 * A wallet can be shown with a long past: after a switch between real and test money, after a
 * recovery, when older pages are read. None of that is told as if it had just come in. The line is
 * drawn once for each wallet of each network, in the ledger's own time, by the first whole page.
 */

import type { TxRecord } from './activityFeed';
import { isDustRecord } from './dust';
import { loadNotifiedMovements, notifiedMovements, notifiedSince, saveNotifiedMovements } from './notifiedMovements';
import { isOwnTool } from './ownTools';
import { isVeilFee } from './platformFee';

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

/** What is remembered of a payment that was told: its transaction, which is the same whoever tells of it. */
const toldAs = ({ hash, id }: TxRecord): string => hash || id;

type News = TxRecord & { type: 'received' | 'sent' };

/**
 * What is to be told of these payments: at most one row of each transaction that is new. The
 * transaction is marked as told, also when nothing in it is worth telling, so that nothing is said
 * later when a source that knows more has other rows for it.
 */
export function newsIn(records: TxRecord[], seen: Set<string>, since: number): News[] {
  const fresh = new Map<string, TxRecord[]>();
  for (const tx of records) {
    // The wallet's past: a page of older payments, or a wallet that is new to this phone.
    if (tx.timestamp <= since || seen.has(toldAs(tx))) continue;
    fresh.set(toldAs(tx), [...(fresh.get(toldAs(tx)) ?? []), tx]);
  }
  for (const key of fresh.keys()) seen.add(key);
  return [...fresh.values()].flatMap((rows) => {
    // A swap, and what goes into a pool or out of it, the person did themselves: nobody paid them.
    // Veil's fee went with something that is told about already.
    const payments = rows.filter((tx): tx is News => (tx.type === 'received' || tx.type === 'sent') && !tx.pool && !isVeilFee(tx));
    // Money that came for money that left is a swap too, as the indexer tells it.
    if (payments.some(({ type }) => type !== payments[0]!.type)) return [];
    // Of what came in, only money is told: a coin that Veil does not know can be anybody's. And what the
    // person took out of Yield or Perps was theirs already.
    return payments.filter((tx) => !isDustRecord(tx) && !(tx.type === 'received' && (tx.unknown || isOwnTool(tx.counterparty)))).slice(0, 1);
  });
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
  const told = newest(records.filter((one) => seen.has(toldAs(one))));
  const before = since.get(of);
  if (before === undefined) since.set(of, told || newest(records) || Math.floor(Date.now() / 1000) - CLOCK_SLACK);
  else if (told - DAY > before) since.set(of, told - DAY);
  else return;
  await saveNotifiedMovements();
}
