import { Address, Asset, Horizon, StrKey, scValToNative, xdr, rpc as SorobanRpc } from '@stellar/stellar-sdk';

import { getNetwork } from './network';
import { getFeePayerAddress } from './activity';
import { withVeilFees, type TxRecord } from './activityFeed';
import { isDustAmount } from './dust';

/** Trim a Horizon amount ("2500.0000000") to a clean grouped number. */
function fmt(raw: string | undefined): string {
  const n = Number(raw ?? '0');
  if (!isFinite(n)) return '0';
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function assetOf(type: string | undefined, code: string | undefined): string {
  return type === 'native' || !type ? 'XLM' : code ?? 'XLM';
}

/**
 * A smart wallet's own transfers are SAC `transfer` EVENTS (invoke ops), which
 * Horizon's payments feed never surfaces. Read them from Soroban RPC's event
 * store instead — but frugally:
 *
 * - QuickNode (mainnet) rejects wide getEvents windows outright with -32001
 *   "request exceeded processing limit threshold" (~3k ledgers max per
 *   request), so scans go chunk by chunk.
 * - The dashboard polls every 15s; a full backscan on every poll would hammer
 *   the RPC into rate-limiting everything sharing the endpoint (balances,
 *   nonce probes). So the backscan runs ONCE per session, its results are
 *   cached, and later calls only scan the few ledgers closed since — one or
 *   two requests per poll at steady state.
 */
const CHUNK = 2_900; // ≈ 4h of ledgers, under QuickNode's processing cap
const BACKSCAN_CHUNKS = 3; // ≈ 12h initial lookback
const MAX_CACHED = 50;
/** Events in one answer of the RPC. */
const EVENTS_PAGE = 100;

const sacScan: { key: string; lastLedger: number; records: TxRecord[] } = {
  key: '',
  lastLedger: 0,
  records: [],
};

/** Scan one [start, end] window, following the cursor a few pages. */
async function scanWindow(
  server: SorobanRpc.Server,
  filters: SorobanRpc.Server.GetEventsRequest['filters'],
  startLedger: number,
  endLedger: number,
): Promise<SorobanRpc.Api.EventResponse[]> {
  const events: SorobanRpc.Api.EventResponse[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 4; page++) {
    // Follow-up pages: cursor and ledger range are mutually exclusive per the
    // RPC, so the walk can overrun endLedger into already-covered ledgers —
    // the id-dedupe downstream absorbs the overlap.
    const res = await server.getEvents(
      cursor ? { cursor, filters, limit: EVENTS_PAGE } : { startLedger, endLedger, filters, limit: EVENTS_PAGE },
    );
    events.push(...res.events);
    cursor = (res as { cursor?: string }).cursor;
    // The RPC gives a cursor with every answer. A page that is not full has all there was.
    if (!cursor || res.events.length < EVENTS_PAGE) break;
  }
  return events;
}


/**
 * The asset code carried in a SAC transfer's fourth topic.
 *
 * The Stellar Asset Contract emits "native" for XLM and "CODE:ISSUER" for an
 * issued asset. Falls back to XLM when the topic is absent, which is what older
 * events look like.
 */
export function assetFromTopic(topic: unknown): string {
  if (!topic) return 'XLM';
  try {
    const raw = String(scValToNative(topic as never));
    if (!raw || raw === 'native') return 'XLM';
    const code = raw.split(':')[0];
    return code && code.length > 0 ? code : 'XLM';
  } catch {
    return 'XLM';
  }
}

async function loadContractSacActivity(addresses: string[], limit: number): Promise<TxRecord[]> {
  const net = getNetwork();
  const key = `${net.name}|${[...addresses].sort().join(',')}`;
  const cached = sacScan.key === key ? sacScan : null;
  try {
    const mine = new Set(addresses);
    const server = new SorobanRpc.Server(net.rpcUrl);
    const latest = await server.getLatestLedger();

    const transferSym = xdr.ScVal.scvSymbol('transfer').toXDR('base64');
    const topics = addresses.flatMap((a) => {
      const scv = xdr.ScVal.scvAddress(new Address(a).toScAddress()).toXDR('base64');
      return [
        [transferSym, scv, '*', '*'],
        [transferSym, '*', scv, '*'],
      ];
    });
    // No contractIds restriction. Pinning this to the native SAC meant the feed
    // could only ever see XLM movements — a USDC transfer out of the smart
    // wallet emitted its event on USDC's SAC and matched nothing, so a
    // confirmed on-chain spend simply never appeared. Matching on topics alone
    // catches every token, which is what the feed is supposed to show.
    const filters = [{ type: 'contract' as const, topics }];

    const events: SorobanRpc.Api.EventResponse[] = [];
    const incremental = !!cached && cached.lastLedger > 0 && latest.sequence - cached.lastLedger < CHUNK;
    if (incremental) {
      if (latest.sequence > cached.lastLedger) {
        // One small window since the last scan; on failure keep the cache and
        // DON'T advance, so the next poll retries the same span.
        try {
          events.push(...(await scanWindow(server, filters, cached.lastLedger + 1, latest.sequence)));
        } catch {
          return cached.records.slice(0, limit);
        }
      }
    } else {
      // Full backscan, newest chunk first so partial coverage keeps the most
      // recent activity. A failed chunk retries once at half width (the RPC's
      // cost estimate varies with ledger contents), then concedes its slice.
      for (let c = 0; c < BACKSCAN_CHUNKS; c++) {
        const endLedger = latest.sequence - c * CHUNK;
        for (const width of [CHUNK, Math.floor(CHUNK / 2)]) {
          try {
            events.push(...(await scanWindow(server, filters, Math.max(1, endLedger - width + 1), endLedger)));
            break;
          } catch {
            // fall through to the narrower width, or concede the chunk
          }
        }
        if (endLedger - CHUNK + 1 <= 1) break;
      }
    }

    const fresh: TxRecord[] = [];
    for (const ev of events) {
      try {
        const topic = ev.topic;
        const from = String(scValToNative(topic[1]!));
        const to = String(scValToNative(topic[2]!));
        // A transfer to an address with a number (M…, W…) carries the amount and the number together.
        const value = scValToNative(ev.value) as bigint | { amount: bigint; to_muxed_id?: unknown };
        const numbered = typeof value === 'object' && value.to_muxed_id != null ? String(value.to_muxed_id) : undefined;
        const amountNum = Number(typeof value === 'object' ? value.amount : value) / 10_000_000;
        if (!Number.isFinite(amountNum)) continue;
        const sent = mine.has(from);
        fresh.push({
          id: ev.id,
          type: sent ? 'sent' : 'received',
          amount: amountNum.toLocaleString('en-US', { maximumFractionDigits: 4 }),
          isDust: isDustAmount(amountNum),
          // The SAC puts the asset in the fourth topic ("native", or
          // "CODE:ISSUER"), which is why the filters above reserve a slot for
          // it. Hardcoding XLM here labelled every USDC movement as XLM.
          asset: assetFromTopic(topic[3]),
          counterparty: sent ? to : from,
          timestamp: ev.ledgerClosedAt ? Math.floor(new Date(ev.ledgerClosedAt).getTime() / 1000) : 0,
          hash: ev.txHash,
          ...(numbered && { numbered }),
        });
      } catch {
        // skip malformed event
      }
    }

    // Merge with the cache, dedupe by event id, newest first.
    const seen = new Set<string>();
    const merged: TxRecord[] = [];
    for (const r of [...fresh, ...(incremental && cached ? cached.records : [])]) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      merged.push(r);
    }
    merged.sort((a, b) => b.timestamp - a.timestamp);

    sacScan.key = key;
    sacScan.lastLedger = latest.sequence;
    sacScan.records = merged.slice(0, MAX_CACHED);
    return sacScan.records.slice(0, limit);
  } catch {
    return cached ? cached.records.slice(0, limit) : [];
  }
}

/** One entry of Horizon's `asset_balance_changes` on an invoke_host_function op. */
type BalanceChange = {
  asset_type?: string;
  asset_code?: string;
  type?: string;
  from?: string;
  to?: string;
  amount?: string;
};

/**
 * Turn a Soroban invocation into a feed row using Horizon's
 * `asset_balance_changes`. This is what makes a swap legible: the op carries
 * every leg (XLM out, USDC in, plus the router's internal hops), so an
 * invocation that both spends and receives is a SWAP rather than two unrelated
 * transfers to contract addresses nobody recognizes. Legs between two
 * addresses that are both ours, or neither, are the router's business and are
 * ignored.
 */
export function invocationToRecord(
  changes: BalanceChange[],
  mine: Set<string>,
  base: { id: string; timestamp: number; hash?: string },
): TxRecord | null {
  const sent = changes.filter((c) => c.from && mine.has(c.from) && !(c.to && mine.has(c.to)));
  const received = changes.filter((c) => c.to && mine.has(c.to) && !(c.from && mine.has(c.from)));

  const assetOfChange = (c: BalanceChange) => assetOf(c.asset_type, c.asset_code);

  if (sent.length > 0 && received.length > 0) {
    const from = sent[0]!;
    const to = received[received.length - 1]!;
    return {
      ...base,
      type: 'swapped',
      amount: fmt(from.amount),
      isDust: isDustAmount(from.amount),
      asset: assetOfChange(from),
      counterparty: String(to.from ?? 'unknown'),
      destAmount: fmt(to.amount),
      destAsset: assetOfChange(to),
    };
  }
  if (sent.length > 0) {
    const c = sent[0]!;
    return { ...base, type: 'sent', amount: fmt(c.amount), isDust: isDustAmount(c.amount), asset: assetOfChange(c), counterparty: String(c.to ?? 'unknown') };
  }
  if (received.length > 0) {
    const c = received[0]!;
    return { ...base, type: 'received', amount: fmt(c.amount), isDust: isDustAmount(c.amount), asset: assetOfChange(c), counterparty: String(c.from ?? 'unknown') };
  }
  return null; // nothing of ours moved (e.g. a pure read, or a deploy)
}

type Reserve = { asset?: string; amount?: string };

/** Putting two tokens into one of Stellar's own pools, or taking them out: one row, with both sums. */
function poolMove(op: Record<string, unknown>, pool: 'in' | 'out', base: Pick<TxRecord, 'id' | 'timestamp' | 'hash'>): TxRecord | null {
  const sums = (op[pool === 'in' ? 'reserves_deposited' : 'reserves_received'] as Reserve[] | undefined) ?? [];
  const [first, second] = sums.map(({ asset = 'native', amount }) => ({ amount: fmt(amount), asset: asset === 'native' ? 'XLM' : asset.split(':')[0]! }));
  if (!first || !second) return null;
  return {
    ...base,
    type: pool === 'in' ? 'sent' : 'received',
    pool,
    ...first,
    isDust: false,
    counterparty: String(op['liquidity_pool_id'] ?? 'unknown'),
    destAmount: second.amount,
    destAsset: second.asset,
  };
}

/**
 * One page of history and the token that asks Horizon for the page before it.
 *
 * `nextCursor` is the paging token of the oldest operation in the page, which
 * is what `.cursor()` wants for the next (older) page in `desc` order. It is
 * null when Horizon returned nothing at all — the history ends there.
 */
export type HorizonActivityPage = {
  records: TxRecord[];
  nextCursor: string | null;
  /** There is nothing before these: the account has no older operation. */
  ended?: boolean;
};

/**
 * Map a Horizon OPERATIONS page into TxRecords.
 *
 * Operations rather than payments: Horizon's payments feed omits
 * `invoke_host_function` entirely, so every Soroban action — smart-wallet
 * spends, swaps, SAC transfers — was invisible to it. The operations feed
 * carries those with full `asset_balance_changes`, has no RPC retention
 * window, and is not subject to the mainnet RPC's rate limits.
 *
 * `mine` is every address that counts as us (the fee-payer and, for a smart
 * wallet, the contract), so direction is judged against both.
 */
/** A classic page plus the operation each row came from, for paging. */
type ClassicActivityPage = HorizonActivityPage & {
  /** Row id → paging token of the operation that produced it. */
  rowTokens: Map<string, string>;
};

const leftover = new Map<string, string>();
/** What an account that was closed still had. The operation does not say it, only its effects do. Null when they were not read. */
async function leftIn(server: Horizon.Server, operation: string): Promise<string | null> {
  const known = leftover.get(operation);
  if (known !== undefined) return known;
  try {
    const { records } = await server.effects().forOperation(operation).call();
    const amount = (records as unknown as { type: string; amount?: string }[]).find(({ type }) => type === 'account_credited')?.amount;
    if (amount === undefined) return null;
    leftover.set(operation, amount);
    return amount;
  } catch {
    return null;
  }
}

async function loadClassicActivity(
  account: string,
  mine: Set<string>,
  limit: number,
  cursor?: string,
  loud = false,
): Promise<ClassicActivityPage> {
  const server = new Horizon.Server(getNetwork().horizonUrl);
  let records: Array<Record<string, unknown>>;
  const asked = Math.min(200, Math.max(limit, limit * 4));
  try {
    // Over-fetch: many operation types (manage_data breadcrumbs, change_trust,
    // contract deploys) yield no feed row, so asking for exactly `limit` ops
    // would return far fewer than `limit` rows.
    let operations = server
      .operations()
      .forAccount(account)
      .order('desc')
      .limit(asked);
    // Older pages are addressed by the paging token of the last operation the
    // user has already seen. In `desc` order that asks for the operations
    // immediately before it, so consecutive pages never overlap.
    if (cursor) operations = operations.cursor(cursor);
    const page = await operations.call();
    records = page.records as unknown as Array<Record<string, unknown>>;
  } catch (error) {
    // A first load degrades to an empty feed. An explicitly requested older
    // page must fail loudly instead: the screen keeps its rows and offers a
    // retry, rather than pretending the history ends here.
    // `loud`: whoever asked can say that it was not read, instead of "nothing yet".
    const missing = (error as { response?: { status?: number } })?.response?.status === 404;
    if (cursor || (loud && !missing)) throw error;
    return { records: [], nextCursor: null, ended: true, rowTokens: new Map() };
  }

  const out: TxRecord[] = [];
  // Which operation produced each row, and where the loop stopped. The cursor
  // has to point at the last operation whose row was SHOWN. The page is
  // over-fetched (up to 200 operations) and the loop stops as soon as `limit`
  // rows exist, so a cursor taken from the raw end of the page would jump over
  // operations (101–200 in a 200-payment page with limit 100) that never became
  // rows — and "Load older" would skip them forever.
  const rowTokens = new Map<string, string>();
  let lastShownIndex = -1;
  let exhausted = true;

  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    const addedFrom = out.length;

    if (String(r['type'] ?? '') === 'invoke_host_function') {
      const changes = (r['asset_balance_changes'] as BalanceChange[] | undefined) ?? [];
      const createdAt = String(r['created_at'] ?? '');
      const record = invocationToRecord(changes, mine, {
        id: String(r['id'] ?? ''),
        timestamp: createdAt ? Math.floor(new Date(createdAt).getTime() / 1000) : 0,
        hash: r['transaction_hash'] ? String(r['transaction_hash']) : undefined,
      });
      if (record) out.push(record);
    } else {
      const type = String(r['type'] ?? '');
      const id = String(r['id'] ?? '');
      const hash = r['transaction_hash'] ? String(r['transaction_hash']) : undefined;
      const createdAt = String(r['created_at'] ?? '');
      const timestamp = createdAt ? Math.floor(new Date(createdAt).getTime() / 1000) : 0;

      if (type === 'payment') {
        const sent = r['from'] === account;
        out.push({
          id,
          type: sent ? 'sent' : 'received',
          amount: fmt(r['amount'] as string),
          isDust: isDustAmount(r['amount'] as string),
          asset: assetOf(r['asset_type'] as string, r['asset_code'] as string),
          counterparty: String((sent ? r['to'] : r['from']) ?? 'unknown'),
          timestamp,
          hash,
          // The number in the address that was paid: which of the person's deposit addresses it was.
          ...(r['to_muxed_id'] != null && { numbered: String(r['to_muxed_id']) }),
        });
      } else if (type === 'liquidity_pool_deposit' || type === 'liquidity_pool_withdraw') {
        const record = poolMove(r, type === 'liquidity_pool_deposit' ? 'in' : 'out', { id, timestamp, hash });
        if (record) out.push(record);
      } else if (type === 'create_account') {
        const sent = r['funder'] === account;
        out.push({
          id,
          type: sent ? 'sent' : 'received',
          amount: fmt(r['starting_balance'] as string),
          isDust: isDustAmount(r['starting_balance'] as string),
          asset: 'XLM',
          counterparty: String((sent ? r['account'] : r['funder']) ?? 'unknown'),
          timestamp,
          hash,
          step: 'opened',
        });
      } else if (type === 'account_merge' && r['into'] === account) {
        const amount = await leftIn(server, id);
        if (amount !== null) {
          out.push({ id, type: 'received', amount: fmt(amount), isDust: isDustAmount(amount), asset: 'XLM', counterparty: String(r['account'] ?? 'unknown'), timestamp, hash, step: 'closed' });
        }
      } else if (type.startsWith('path_payment')) {
        const sent = r['from'] === account;
        out.push({
          id,
          type: 'swapped',
          amount: fmt((r['source_amount'] as string) ?? (r['amount'] as string)),
          isDust: isDustAmount((r['source_amount'] as string) ?? (r['amount'] as string)),
          asset: assetOf(r['source_asset_type'] as string, r['source_asset_code'] as string),
          counterparty: String((sent ? r['to'] : r['from']) ?? 'unknown'),
          timestamp,
          hash,
          destAmount: fmt(r['amount'] as string),
          destAsset: assetOf(r['asset_type'] as string, r['asset_code'] as string),
        });
      }
    }

    if (out.length > addedFrom) {
      lastShownIndex = i;
      const token = r['paging_token'] ? String(r['paging_token']) : '';
      if (token) {
        for (let k = addedFrom; k < out.length; k++) rowTokens.set(out[k]!.id, token);
      }
    }
    if (out.length >= limit) {
      exhausted = false;
      break;
    }
  }

  // A whole page that was consumed ends at its last operation, as before; a
  // page that stopped early ends at the operation of the last row shown.
  const cursorIndex = exhausted ? records.length - 1 : lastShownIndex;
  const cursorRecord = cursorIndex >= 0 ? records[cursorIndex] : undefined;
  // Fewer than were asked for: the account has no operation before these.
  const ended = exhausted && records.length < asked;
  const nextCursor =
    cursorRecord && cursorRecord['paging_token'] ? String(cursorRecord['paging_token']) : null;

  return { records: withVeilFees(out), nextCursor, ended, rowTokens };
}

/**
 * Load one page of an account's activity. Without a cursor this is the first
 * load: classic wallets read Horizon's operations feed directly, and contract
 * wallets merge two sources IN PARALLEL — the fee-payer G-account's classic
 * operations and the contract's SAC transfer events — so a slow event scan
 * never delays the classic half.
 *
 * With a cursor it loads the OLDER page the token points at, from Horizon
 * only. Soroban RPC events cannot be paged back beyond their short retention
 * window, so older pages of a smart wallet's history are honestly whatever
 * Horizon still has; the screen says so.
 *
 * `onPayments` hears the fee-payer's operations of a contract wallet as soon as
 * they are there, before the events are. They are to be looked at only: what is
 * new is judged by the whole page, or the events after them would be announced
 * as new payments.
 */
export async function loadHorizonActivityPage(
  address: string,
  limit = 25,
  cursor?: string,
  { loud = false, onPayments }: { loud?: boolean; onPayments?: (records: TxRecord[]) => void } = {},
): Promise<HorizonActivityPage> {
  if (!StrKey.isValidContract(address)) {
    const page = await loadClassicActivity(address, new Set([address]), limit, cursor, loud);
    return { records: page.records, nextCursor: page.nextCursor, ended: page.ended };
  }

  const feePayer = await getFeePayerAddress();
  const mine = new Set(feePayer ? [address, feePayer] : [address]);

  if (cursor) {
    // No fee payer means no Horizon feed to page through for this wallet.
    if (!feePayer) return { records: [], nextCursor: null, ended: true };
    const page = await loadClassicActivity(feePayer, mine, limit, cursor);
    return { records: page.records, nextCursor: page.nextCursor, ended: page.ended };
  }

  const [contractRecords, classic] = await Promise.all([
    loadContractSacActivity([...mine], limit),
    feePayer
      ? loadClassicActivity(feePayer, mine, limit, undefined, loud).then((page) => {
          onPayments?.(page.records);
          return page;
        })
      : Promise.resolve<ClassicActivityPage>({ records: [], nextCursor: null, ended: true, rowTokens: new Map() }),
  ]);

  if (contractRecords.length === 0) return { records: classic.records, nextCursor: classic.nextCursor, ended: classic.ended };
  // Merge classic + contract records, deduped by tx hash. Horizon is the
  // richer source (a swap arrives as one 'swapped' row rather than a bare
  // outgoing transfer), so where both describe the same transaction Horizon's
  // version wins and the event-derived one is dropped.
  const seen = new Set(classic.records.map((r) => r.hash).filter(Boolean));
  const merged = [...classic.records, ...contractRecords.filter((r) => !r.hash || !seen.has(r.hash))].sort(
    (a, b) => b.timestamp - a.timestamp,
  );
  let kept = merged.slice(0, limit);
  // Asked by identity, not by whether a row has a paging token: a classic row
  // that is already on screen must never be added a second time.
  const classicIds = new Set(classic.records.map((r) => r.id));
  if (classic.records.length > 0 && !kept.some((r) => classicIds.has(r.id))) {
    // The trim dropped every classic row. Contract rows cannot be paged, so
    // dropping one to make room would lose it for good; instead keep the newest
    // classic row as one extra row. Exceeding the limit by one in this rare case
    // is safe because the cursor below resumes after that classic row, so older
    // classic rows still arrive on the next page and every contract row shown
    // here stays reachable on screen.
    kept = [...kept, classic.records[0]!].sort((a, b) => b.timestamp - a.timestamp);
  }
  // Resume after the oldest classic row still on screen: classic rows the trim
  // removed are older than it, so the next page returns them instead of
  // skipping them. With no classic row at all, the page cursor stands.
  let nextCursor = classic.nextCursor;
  for (let i = kept.length - 1; i >= 0; i--) {
    const token = classic.rowTokens.get(kept[i]!.id);
    if (token) {
      nextCursor = token;
      break;
    }
  }
  const ended = classic.ended && classic.records.every((r) => kept.includes(r));
  return { records: kept, nextCursor, ended };
}

/**
 * Load an account's recent activity. Classic wallets read Horizon's payments
 * feed directly. Contract wallets merge two sources IN PARALLEL — the
 * fee-payer G-account's classic payments and the contract's SAC transfer
 * events — so a slow event scan never delays the classic half.
 */
export async function loadHorizonActivity(address: string, limit = 25): Promise<TxRecord[]> {
  return (await loadHorizonActivityPage(address, limit)).records;
}
