import { useEffect, useState, useCallback, useRef } from 'react';
import { AppState, type NativeEventSubscription } from 'react-native';

import { assetCodeForContractId } from './assets';
import { UNKNOWN_COIN } from './coinNames';
import { getNetwork } from './network';
import { isVeilFee } from './platformFee';
import { routedWraithUrl } from './wraithBase';
import { isDustAmount } from './dust';

// ── Types ───────────────────────────────────────────────────────────────────

export interface TxRecord {
  id: string;
  type: 'sent' | 'received' | 'swapped';
  amount: string;
  asset: string;
  /** The coin by its issuer too, "native" or "CODE:ISSUER" (lib/coinNames.ts). The indexer does not say it. */
  coin?: string;
  /** Veil does not know who made the coin. */
  unknown?: boolean;
  counterparty: string;
  timestamp: number;
  hash?: string;
  memo?: string;
  /** SAC contract id the indexer reported, kept so an unregistered token stays identifiable. */
  contractId?: string;
  /** True when the raw amount is too small to display at 4-decimal precision. */
  isDust?: boolean;
  // What a swap gave, or the second of the two tokens of a pool.
  destAmount?: string;
  destAsset?: string;
  destCoin?: string;
  /** Both sums went into one of Stellar's pools, or came back out of it. */
  pool?: 'in' | 'out';
  /** The payment opened the account it went to, or it is all that was left of an account that was closed. */
  step?: 'opened' | 'closed';
  /** Everything that moved with it is counted in it already. */
  whole?: boolean;
  /** The number in the address that was paid (M…, W…), as decimal text: which deposit address it was. */
  numbered?: string;
  /** Veil's fee: what the same transaction did besides, a swap or a payment to this address. */
  feeFor?: 'swap' | { to: string };
  /** The fee that went to Veil in the same transaction, in the feed's own rounding. */
  veilFee?: { amount: string; asset: string };
  /** What Stellar's exchange kept of a swap. It is in `amount`, which is all that left. */
  exchangeFee?: { amount: string; asset: string };
}

/**
 * A fee and what it was for are signed in one transaction, and come as two rows. Each of
 * the two is told of the other. A swap comes before a payment: an indexer can give both
 * for the same transaction.
 */
export function withVeilFees(all: TxRecord[]): TxRecord[] {
  const records = inOneMove(all);
  const fees = new Map<string, TxRecord>();
  for (const one of records) if (one.hash && isVeilFee(one)) fees.set(one.hash, one);
  if (!fees.size) return records;
  const beside = new Map<string, TxRecord>();
  for (const one of records) {
    if (!one.hash || !fees.has(one.hash) || isVeilFee(one) || one.type === 'received') continue;
    if (!beside.has(one.hash) || one.type === 'swapped') beside.set(one.hash, one);
  }
  return records.map((one) => {
    const fee = one.hash ? fees.get(one.hash) : undefined;
    if (!fee) return one;
    const other = beside.get(one.hash!);
    if (one === fee) return other ? { ...one, feeFor: other.type === 'swapped' ? 'swap' : { to: other.counterparty } } : one;
    return one === other ? { ...one, veilFee: { amount: fee.amount, asset: fee.asset } } : one;
  });
}

const amountOf = (text: string | undefined): number => Number((text ?? '0').replace(/,/g, '')) || 0;

/**
 * Money that went to an account which the same transaction opened, or that came from one
 * which it closed, is one movement: the coin with the XLM beside it, or all the XLM. That
 * is how a money link is made, taken and taken back (shared/lib/moneyLink.ts).
 */
export function inOneMove(records: TxRecord[]): TxRecord[] {
  const moves = new Map<string, TxRecord[]>();
  const keyOf = (one: TxRecord) => `${one.hash}|${one.type}|${one.counterparty}`;
  for (const one of records) if (one.hash && one.type !== 'swapped' && !one.pool) moves.set(keyOf(one), [...(moves.get(keyOf(one)) ?? []), one]);
  const into = new Map<TxRecord, TxRecord | null>();
  for (const all of moves.values()) {
    if (all.length < 2 || !all.some(({ step }) => step)) continue;
    const coins = all.filter(({ asset, unknown }) => unknown || asset !== 'XLM');
    // XLM is told by itself when Veil does not know the coin beside it.
    if (coins.length > 1 || coins[0]?.unknown) continue;
    const done = all.find(({ whole }) => whole);
    const xlm = all.filter(({ asset }) => asset === 'XLM').reduce((sum, { amount }) => sum + amountOf(amount), 0).toLocaleString('en-US', { maximumFractionDigits: 4 });
    const kept = done ?? coins[0] ?? all[0];
    for (const one of all) into.set(one, null);
    into.set(kept, done ?? { ...kept, whole: true, ...(coins[0] ? { destAmount: xlm, destAsset: 'XLM', destCoin: 'native' } : { amount: xlm, isDust: false }) });
  }
  return into.size ? records.flatMap((one) => (into.has(one) ? (into.get(one) ?? []) : one)) : records;
}

type ActivityListener = (records: TxRecord[]) => void;

/**
 * The indexer is reachable but does not index this network.
 *
 * Distinct from a failure on purpose. Wraith runs testnet only today; a mainnet
 * wallet asking it for transfers is not broken, it is asking a question this
 * deployment cannot answer, and the app already has Horizon for that. Logging
 * it as a failure every fifteen seconds teaches the user to distrust a working
 * app.
 */
export class IndexerNetworkUnsupported extends Error {
  readonly network: string;
  constructor(network: string) {
    super(`The indexer does not serve ${network}`);
    this.name = 'IndexerNetworkUnsupported';
    this.network = network;
  }
}

// ── Module-level store (survives component remounts) ────────────────────────

let _records: TxRecord[] = [];
let _listeners = new Set<ActivityListener>();
let _pollInterval: ReturnType<typeof setInterval> | null = null;
let _appStateSub: NativeEventSubscription | null = null;
let _currentAddress: string | null = null;
let _wraithUrl: string | null = null;
/** Reset whenever polling is re-armed, so a network switch can say its piece once. */
let _warnedUnsupported = false;

/** A request we cancelled ourselves, not a network that failed. */
function isAbort(err: unknown): boolean {
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
    return err.name === 'AbortError' || err.name === 'TimeoutError';
  }
  if (!(err instanceof Error)) return false;
  return err.name === 'AbortError' || err.name === 'TimeoutError' || err.message === 'Aborted';
}

// Default polling interval: 15 seconds
const POLL_MS = 15_000;

function notify(): void {
  const snapshot = [..._records];
  for (const listener of _listeners) {
    listener(snapshot);
  }
}

// ── Wraith API helpers ──────────────────────────────────────────────────────

export interface WraithTransfer {
  id: number;
  eventType: string;
  fromAddress: string | null;
  toAddress: string | null;
  amount: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  contractId: string;
}

interface WraithResponse {
  transfers: WraithTransfer[];
}

/**
 * Map one indexer transfer to a feed record.
 *
 * The asset comes from the transfer's `contractId`, resolved through the
 * verified registry in `lib/assets.ts` (pinned by issuer, per network) —
 * never assumed to be XLM. A contract no registered asset derives gets a
 * short neutral label and keeps its contract id on the record, so an unknown
 * token is shown as unknown rather than mislabelled as the native asset.
 *
 * The amount is formatted exactly as `lib/horizonActivity.ts` formats a
 * Horizon amount (grouped, at most four fraction digits), because
 * `movementKey` joins hash, type, counterparty, amount and asset: the same
 * payment arriving from both sources only dedupes when both rows spell the
 * amount and asset the same way. `5.0000000`/`XLM` against Horizon's
 * `5`/`USDC` could never match, so one payment was listed twice.
 *
 * A path-payment row carries only this one leg — the indexer sends no second
 * amount or asset — so it is shown as the transfer it is. Inventing a swap
 * with the same amount and asset on both sides would put made-up figures in
 * the user's history.
 */
export function wraithTransferToTxRecord(
  t: WraithTransfer,
  userAddress: string,
  network: 'mainnet' | 'testnet' = getNetwork().name,
): TxRecord {
  const isSent =
    t.fromAddress !== null &&
    t.fromAddress.toUpperCase() === userAddress.toUpperCase();

  // Parse amount safely (fall back to '0' if missing or invalid). The indexer
  // reports raw stroops; Horizon reports a decimal string its `fmt` trims to
  // a grouped number with at most four fraction digits — mirror that here.
  const rawAmount = t.amount ?? '0';
  const numericAmount = Number(rawAmount);
  const safeAmount = Number.isFinite(numericAmount) ? Math.abs(numericAmount) / 10_000_000 : 0;
  const amount = safeAmount.toLocaleString('en-US', { maximumFractionDigits: 4 });

  // Parse timestamp safely
  let timestamp = 0;
  if (t.ledgerClosedAt) {
    const ts = new Date(t.ledgerClosedAt).getTime();
    if (Number.isFinite(ts)) timestamp = Math.floor(ts / 1000);
  }

  const knownCode = t.contractId ? assetCodeForContractId(t.contractId, network) : null;
  const asset =
    knownCode ??
    (t.contractId
      ? `${UNKNOWN_COIN} ${t.contractId.slice(0, 4)}\u2026${t.contractId.slice(-4)}`
      : UNKNOWN_COIN);

  return {
    id: `w-${t.id}`,
    type: isSent ? 'sent' : 'received',
    amount,
    asset,
    ...(knownCode ? {} : { unknown: true }),
    counterparty: isSent
      ? t.toAddress ?? 'unknown'
      : t.fromAddress ?? 'unknown',
    timestamp,
    hash: t.txHash,
    ...(t.contractId ? { contractId: t.contractId } : {}),
    // An amount that cannot be read is not dust: it falls back to 0 above.
    isDust: t.amount != null && Number.isFinite(numericAmount) && isDustAmount(safeAmount),
  };
}

/**
 * Fetch transfers for a given Stellar address from the Wraith indexer.
 *
 * Throws on network, HTTP or parse failure. Returning an empty array instead
 * would make "the indexer is unreachable" indistinguishable from "this wallet
 * has no transfers", and the caller needs to tell a user those apart.
 */
async function fetchTransfers(
  wraithUrl: string,
  address: string,
): Promise<TxRecord[]> {
  // /accounts/:address/transfers, not /transfers/:address. The path was
  // inverted, so every poll 404'd — invisible until EXPO_PUBLIC_WRAITH_URL was
  // set, because with no URL configured the fetch never ran at all.
  //
  // The network has to travel with the request. Without it the indexer answers
  // for its own default, so a mainnet wallet was being shown a testnet index —
  // an empty feed that looked like "no transfers" rather than "asked the wrong
  // chain", which is the only reason it went unnoticed. Asking for a network an
  // indexer does not serve is a deployment fact, not a fault: it is reported as
  // its own error so the caller can fall back to Horizon quietly.
  const network = getNetwork().name;
  const base = await routedWraithUrl(wraithUrl);
  const url = `${base}/accounts/${encodeURIComponent(address)}/transfers?limit=50&network=${network}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 400 || res.status === 404) {
    throw new IndexerNetworkUnsupported(network);
  }
  if (!res.ok) {
    throw new Error(`Wraith returned HTTP ${res.status}`);
  }

  const data = (await res.json()) as WraithResponse;
  if (!data.transfers || !Array.isArray(data.transfers)) {
    throw new Error('Wraith returned an unexpected response shape');
  }

  return data.transfers.map((t) => wraithTransferToTxRecord(t, address));
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Replace the store with a batch of pre-fetched records (e.g. initial load).
 * Notifies all subscribers.
 *
 * Pass `{ merge: true }` for a refresh. The feed is rebuilt from sources that
 * can each degrade independently — a rate-limited RPC event scan, a Horizon
 * page that times out — so a refresh that returns fewer rows usually means one
 * source blinked, not that history vanished. Replacing wholesale made the feed
 * visibly empty and refill every few polls; merging keeps the union, newest
 * first, with the incoming (fresher) version of a row winning on id collision.
 * A transaction that a better source tells of takes the place of its first rows.
 *
 * Wiping still has to be possible, so the default stays replace: switching
 * wallets must not leave the previous wallet's rows on screen.
 */
export function hydrateActivityFeed(records: TxRecord[], options?: { merge?: boolean }): void {
  if (!options?.merge) {
    _records = withVeilFees(records);
    notify();
    return;
  }

  const byMovement = new Map<string, TxRecord>();
  // Incoming wins on collision: it is the fresher read of the same movement.
  for (const r of bestTold([..._records, ...records])) byMovement.set(movementKey(r), r);
  _records = withVeilFees([...byMovement.values()].sort((a, b) => b.timestamp - a.timestamp));
  notify();
}

/**
 * Identity of a *movement of funds*, as distinct from identity of a row.
 *
 * A payment can reach this feed through two sources with two different ids:
 * the contract's SAC transfer event and the fee-payer's classic Horizon
 * payment. `loadHorizonActivity` reconciles them by hash within a single
 * fetch, but across polls the winning source can change — the classic leg is
 * indexed a moment later than the event — so the same payment arrives first as
 * `ev.id` and then as the Horizon operation id. Keyed by id, both survive and
 * the user sees their transfer twice.
 *
 * The hash alone is too coarse to key on: a bulk payout is one transaction
 * carrying many payments, and collapsing by hash would show one row instead of
 * five. Counterparty, amount and asset separate those, and are identical
 * across the two sources describing one movement. Coins that Veil does not know
 * can share a name, so those go by their issuer too.
 */
export function movementKey(r: TxRecord): string {
  if (!r.hash) return r.id;
  return `${r.hash}|${r.type}|${r.counterparty}|${r.amount}|${(r.unknown && r.coin) || r.asset}`;
}

/** How much each source knows of a transaction, by the ids it gives: the indexer "w-1", the network's events "123-0", and Horizon most of all. */
const knowsOf = ({ id }: TxRecord): number => (id.startsWith('w-') ? 0 : /^\d+-\d+$/.test(id) ? 1 : 2);

/**
 * Every transaction as one source tells it, the one that knows most of it. They
 * do not cut it into the same rows, so their rows never stand side by side: what
 * is one swap for Horizon is two transfers for the indexer.
 */
function bestTold(records: TxRecord[]): TxRecord[] {
  const best = new Map<string, number>();
  for (const r of records) if (r.hash) best.set(r.hash, Math.max(best.get(r.hash) ?? 0, knowsOf(r)));
  return records.filter((r) => !r.hash || knowsOf(r) === best.get(r.hash));
}

/**
 * Append new records, deduplicating by movement and sorting newest-first.
 * Notifies all subscribers.
 */
export function appendActivityFeed(newRecords: TxRecord[]): void {
  const there = new Set(_records);
  const present = new Set(_records.map(movementKey));
  const rows = bestTold([..._records, ...newRecords.filter((r) => !present.has(movementKey(r)))]);
  if (rows.every((r) => there.has(r))) return;
  _records = withVeilFees(rows.sort((a, b) => b.timestamp - a.timestamp));
  notify();
}

/**
 * Subscribe to activity feed changes. Returns an unsubscribe function.
 * The listener is called immediately with the current snapshot.
 */
export function subscribeActivityFeed(listener: ActivityListener): () => void {
  _listeners.add(listener);
  listener([..._records]);
  return () => {
    _listeners.delete(listener);
  };
}

/**
 * Start polling the Wraith indexer for new transfers for the given address.
 * Pass `null` for `wraithUrl` to skip Wraith (fetch will be skipped).
 * Safe to call multiple times — only one poll loop runs at a time.
 */
export function startPolling(address: string, wraithUrl: string | null): void {
  if (
    _pollInterval &&
    _currentAddress === address &&
    _wraithUrl === wraithUrl
  ) {
    return; // already polling this address
  }

  stopPolling();
  _warnedUnsupported = false;
  _currentAddress = address;
  _wraithUrl = wraithUrl;

  if (!wraithUrl) return;

  const tick = async () => {
    try {
      const fresh = await fetchTransfers(wraithUrl, address);
      // Another wallet, or the other money, may be shown by the time the answer comes.
      if (fresh.length > 0 && _currentAddress === address && _wraithUrl === wraithUrl) {
        appendActivityFeed(fresh);
      }
    } catch (err) {
      // A poll failure is not the caller's problem to handle — it runs on a
      // timer with nobody awaiting it, so an unhandled rejection here becomes
      // a red box on the screen every few seconds while the feed itself is
      // perfectly usable from Horizon. The initial load still throws, because
      // there the caller CAN distinguish "unreachable" from "no transfers".
      //
      // Two things are not failures and must not be logged as such. A cancelled
      // request is the app's own doing (a reload, a teardown), and this line
      // printing "poll failed: Aborted" after every Fast Refresh reads as a
      // broken network. A network the indexer does not serve is a deployment
      // fact, true on every tick, and worth saying exactly once.
      if (isAbort(err)) return;
      if (err instanceof IndexerNetworkUnsupported) {
        if (!_warnedUnsupported) {
          _warnedUnsupported = true;
          console.info(`[activity] ${err.message} — using Horizon for this wallet.`);
        }
        return;
      }
      console.warn('[activity] poll failed:', err instanceof Error ? err.message : err);
    }
  };

  const start = () => {
    if (_pollInterval === null) _pollInterval = setInterval(() => void tick(), POLL_MS);
  };
  const stop = () => {
    if (_pollInterval !== null) {
      clearInterval(_pollInterval);
      _pollInterval = null;
    }
  };

  if (AppState.currentState === 'active') start();

  // Backgrounded, this stops. Nothing reads the feed behind a locked screen,
  // and every tick is an indexer request; a phone left in a pocket would
  // otherwise spend the hour making them.
  _appStateSub = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      void tick();
      start();
    } else {
      stop();
    }
  });
}

/**
 * Stop the polling loop and clear the current address.
 */
export function stopPolling(): void {
  _appStateSub?.remove();
  _appStateSub = null;
  if (_pollInterval !== null) {
    clearInterval(_pollInterval);
    _pollInterval = null;
  }
  _currentAddress = null;
  _wraithUrl = null;
}

// ── React hook ──────────────────────────────────────────────────────────────

/**
 * React hook that subscribes to the activity feed store.
 * Returns the current list of records, updating whenever the store changes.
 */
export function useActivityFeed(): TxRecord[] {
  const [records, setRecords] = useState<TxRecord[]>(() => [..._records]);

  useEffect(() => {
    return subscribeActivityFeed(setRecords);
  }, []);

  return records;
}

/**
 * React hook that fetches the initial activity feed from Wraith, hydrates the
 * store, starts polling for live updates, and cleans up on unmount.
 *
 * @param address - The Stellar address (C... or G...) to fetch transfers for.
 * @param wraithUrl - The base URL of the Wraith indexer (e.g. from env).
 */
export function useInitActivityFeed(
  address: string | null,
  wraithUrl: string | null,
): { loading: boolean; error: string | null; refresh: () => Promise<void> } {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const initiatedRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!address) return;
    if (!wraithUrl) {
      setLoading(false);
      return;
    }

    try {
      const records = await fetchTransfers(wraithUrl, address);
      if (records.length > 0 && initiatedRef.current === address) hydrateActivityFeed(records, { merge: true });
      setError(null);
    } catch (err) {
      // An indexer that does not serve this network is not an error the user
      // can act on, and the dashboard loads the same history from Horizon
      // anyway. Surfacing it would put a red banner over a screen that is
      // about to fill with correct data.
      if (err instanceof IndexerNetworkUnsupported || isAbort(err)) {
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load activity');
      }
    } finally {
      setLoading(false);
    }
  }, [address, wraithUrl]);

  useEffect(() => {
    if (!address) return;

    // Only run initial load once per address
    if (initiatedRef.current === address) return;
    initiatedRef.current = address;

    setLoading(true);
    load();

    startPolling(address, wraithUrl);

    return () => {
      // Don't stop polling on unmount — keep feed alive for other screens.
      // stopPolling() is called explicitly when the user switches accounts.
    };
  }, [address, wraithUrl, load]);

  return { loading, error, refresh: load };
}