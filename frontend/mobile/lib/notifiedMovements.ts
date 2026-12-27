/**
 * The transactions the user has already been notified about, shared by the
 * foreground notifier (hooks/useNotifications.ts) and the background check
 * (lib/backgroundActivity.ts).
 *
 * One set in memory, one copy on disk. When the background check runs inside a
 * live app process it must see what the foreground already announced, and the
 * other way round — two sets would tell the user about the same payment twice.
 *
 * Why it is on disk at all: `subscribeActivityFeed` replays the current records
 * to a new subscriber immediately, and on a fresh JS context that is an empty
 * array — so the "first snapshot" that seeded an in-memory set seeded nothing,
 * and every historical transfer then arrived looking brand new. One
 * notification per past payment, on every cold start. Persisting fixes that,
 * and keeps the case that must still work: a transfer that arrives while the
 * app is closed is not in the stored set, so it still notifies.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

/** AsyncStorage key holding the seen-notifications watermark. Wallet-derived: cleared on reset. */
export const NOTIFIED_MOVEMENTS_KEY = 'veil_notified_movements';
/** AsyncStorage key holding, for each wallet of each network, the time from which payments are news. */
export const NOTIFIED_SINCE_KEY = 'veil_notified_since';
/** Enough to cover any plausible backlog; the feed itself only holds 50. */
const SEEN_LIMIT = 300;

const seen = new Set<string>();
const since = new Map<string, number>();
let diskRead: Promise<boolean> | null = null;

/** The live set. Mutate it, then call {@link saveNotifiedMovements}. */
export function notifiedMovements(): Set<string> {
  return seen;
}

/** From when on payments are news, by wallet (lib/newPayments.ts draws the line). Saved with the set. */
export function notifiedSince(): Map<string, number> {
  return since;
}

/**
 * Load what is stored into memory (once per JS context).
 *
 * Resolves `true` when the app has shown payments on this phone before, `false`
 * on a fresh install.
 */
export async function loadNotifiedMovements(): Promise<boolean> {
  diskRead ??= (async () => {
    try {
      const lines: unknown = JSON.parse((await AsyncStorage.getItem(NOTIFIED_SINCE_KEY)) ?? '{}');
      for (const [of, at] of Object.entries(lines ?? {})) if (typeof at === 'number') since.set(of, at);
    } catch {
      // Unreadable: the next whole page draws the line again.
    }
    try {
      const raw = await AsyncStorage.getItem(NOTIFIED_MOVEMENTS_KEY);
      if (raw === null) return false;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return false;
      // An entry of an earlier Veil is one payment, "transaction|type|…", and the transaction is what counts.
      for (const k of parsed) if (typeof k === 'string') seen.add(k.split('|')[0]!);
      return true;
    } catch {
      return false;
    }
  })();
  const stored = await diskRead;
  return stored || seen.size > 0;
}

export async function saveNotifiedMovements(): Promise<void> {
  try {
    await AsyncStorage.setItem(NOTIFIED_MOVEMENTS_KEY, JSON.stringify([...seen].slice(-SEEN_LIMIT)));
    await AsyncStorage.setItem(NOTIFIED_SINCE_KEY, JSON.stringify(Object.fromEntries(since)));
  } catch {
    /* storage full or unavailable: worst case a notification repeats */
  }
}

/** Counts a transaction as told. It is the person's own, and what comes back with it is no news to them. */
export async function countAsTold(hash: string): Promise<void> {
  // Without what is on disk, the list that is saved would forget all that was told before.
  await loadNotifiedMovements();
  seen.add(hash);
  await saveNotifiedMovements();
}

/** Test-only: forget the in-memory state. */
export function __resetNotifiedMovementsForTest(): void {
  seen.clear();
  since.clear();
  diskRead = null;
}
