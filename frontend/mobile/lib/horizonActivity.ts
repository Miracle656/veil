import { Address, Asset, Horizon, StrKey, scValToNative, xdr, rpc as SorobanRpc } from '@stellar/stellar-sdk';

import { coinOf, exchangeFees, givenFor, isOwnSwap, sumOf } from '../shared/lib/exchangeFee';
import { whatMoved, type Transfer } from '../shared/lib/whatMoved';
import { getNetwork, type VeilNetworkName } from './network';
import { getFeePayerAddress } from './activity';
import { withVeilFees, type TxRecord } from './activityFeed';
import { namedCoin } from './coinNames';
import { DUST_AMOUNT_LABEL, isDustAmount } from './dust';

/** Trim a Horizon amount ("2500.0000000") to a clean grouped number. */
function fmt(raw: string | undefined): string {
  const n = Number(raw ?? '0');
  if (!isFinite(n)) return '0';
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/** A coin by its issuer too, "native" or "CODE:ISSUER". */
function coinFrom(type: string | undefined, code = '', issuer = ''): string {
  return type === 'native' || !type ? 'native' : `${code}:${issuer}`;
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

/** The first and the last of some ledgers. */
type Stretch = [first: number, last: number];

const sacScan: { key: string; lastLedger: number; records: TxRecord[]; /** Ledgers that no node gave the events of. They are asked for again. */ missed: Stretch[] } = {
  key: '',
  lastLedger: 0,
  records: [],
  missed: [],
};

/** The number of the network's last ledger. It is in what a node says of itself, which is a few bytes. Asked for the last ledger, the node sends all of it. */
async function lastLedgerOf(server: SorobanRpc.Server): Promise<number> {
  const said = await server.getHealth().catch(() => null);
  return said?.latestLedger || (await server.getLatestLedger()).sequence;
}

/** Scan one [start, end] window, with both of these ledgers, following the cursor a few pages. `latestLedger` is the last that the node had. */
async function scanWindow(
  server: SorobanRpc.Server,
  filters: SorobanRpc.Server.GetEventsRequest['filters'],
  startLedger: number,
  endLedger: number,
): Promise<{ events: SorobanRpc.Api.EventResponse[]; latestLedger: number }> {
  const events: SorobanRpc.Api.EventResponse[] = [];
  let latestLedger = Infinity;
  let cursor: string | undefined;
  for (let page = 0; page < 4; page++) {
    // Follow-up pages: cursor and ledger range are mutually exclusive per the
    // RPC, so the walk can overrun endLedger into already-covered ledgers —
    // the id-dedupe downstream absorbs the overlap.
    const res = await server.getEvents(
      // The RPC leaves out the ledger that is given as the end.
      cursor ? { cursor, filters, limit: EVENTS_PAGE } : { startLedger, endLedger: endLedger + 1, filters, limit: EVENTS_PAGE },
    );
    events.push(...res.events);
    latestLedger = Math.min(latestLedger, res.latestLedger);
    cursor = (res as { cursor?: string }).cursor;
    // The RPC gives a cursor with every answer. A page that is not full has all there was.
    if (!cursor || res.events.length < EVENTS_PAGE) break;
  }
  return { events, latestLedger };
}

/** The contract that this network has for a coin, "native" or "CODE:ISSUER". It is worked out once in a look, since that takes a hash. */
function coinContracts(networkPassphrase: string): (coin: string) => string {
  const known = new Map<string, string>();
  return (coin) => {
    const [code, issuer] = coin.split(':');
    const contract = known.get(coin) ?? (coin === 'native' ? Asset.native() : new Asset(code, issuer)).contractId(networkPassphrase);
    known.set(coin, contract);
    return contract;
  };
}

/** An operation as Horizon tells it. */
type Operation = Transfer & { id: string; created_at?: string; paging_token?: string; [field: string]: unknown };

/** A transfer in the network's events, as the payment that Horizon would tell. Null when it cannot be read, or is not from the contract of its coin. */
function paymentOf(ev: SorobanRpc.Api.EventResponse, contractOf: (coin: string) => string): Operation | null {
  try {
    // The coin is in the fourth topic, and the coin's own contract is the one that knows of its transfers.
    const [, from, to, coin] = ev.topic.map((part) => String(scValToNative(part)));
    if (ev.contractId?.contractId() !== contractOf(coin)) return null;
    // A transfer to an address with a number (M…, W…) carries the amount and the number together.
    const value = scValToNative(ev.value) as bigint | { amount: bigint; to_muxed_id?: unknown };
    const { amount, to_muxed_id } = typeof value === 'object' ? value : { amount: value, to_muxed_id: undefined };
    const units = BigInt(amount);
    if (units < 0n) return null;
    return {
      id: ev.id,
      type: 'payment',
      transaction_hash: ev.txHash,
      created_at: ev.ledgerClosedAt,
      from,
      to,
      amount: sumOf(units),
      ...(coin === 'native' ? { asset_type: 'native' } : { asset_type: 'credit', asset_code: coin.split(':')[0], asset_issuer: coin.split(':')[1] }),
      to_muxed_id,
    };
  } catch {
    return null;
  }
}

/**
 * The transfers of one operation as one, where they are. On Stellar's exchange an operation pays
 * each offer that it takes and is paid by it, and its last transfer hands over all that was bought:
 * that is one swap, or one payment by way of another coin. So is a contract that takes one coin and
 * gives another. Two coins that go into a pool, or come out of it, are one move. Anything else
 * is a payment for each coin and each address.
 */
function inOne(legs: Operation[], mine: Set<string>): Operation[] {
  const out = legs.filter(({ from, to }) => mine.has(from!) && !mine.has(to!));
  const into = legs.filter(({ from, to }) => !mine.has(from!) && mine.has(to!));

  const pool = legs.length !== 2 ? '' : out.length === 2 ? out[0]!.to! : into.length === 2 ? into[0]!.from! : '';
  if (StrKey.isValidLiquidityPool(pool)) {
    const [type, reserves] = out.length ? ['liquidity_pool_deposit', 'reserves_deposited'] : ['liquidity_pool_withdraw', 'reserves_received'];
    return [{ ...legs[0]!, type, liquidity_pool_id: pool, [reserves]: legs.map((one) => ({ asset: coinOf(one), amount: one.amount })) }];
  }

  // What only went from one address of the person's to the other is told as that.
  const moved = whatMoved(legs, mine);
  return moved.length ? moved : legs;
}

/** The events of one look, as the operations that Horizon would tell, in the order of the ledger. */
function operationsOf(events: SorobanRpc.Api.EventResponse[], mine: Set<string>, networkPassphrase: string): Operation[] {
  const operations = new Map<string, Operation[]>();
  const contractOf = coinContracts(networkPassphrase);
  // The same event can be in two answers. Its id begins with the number of its operation.
  for (const ev of new Map(events.map((one) => [one.id, one])).values()) {
    const leg = paymentOf(ev, contractOf);
    const of = `${ev.txHash} ${ev.id.split('-')[0]}`;
    if (leg) operations.set(of, [...(operations.get(of) ?? []), leg]);
  }
  return [...operations.values()].flatMap((legs) => inOne(legs, mine));
}

/** `partly`: some of the last hours could not be read. */
async function loadContractSacActivity(addresses: string[], limit: number): Promise<{ records: TxRecord[]; partly: boolean }> {
  const net = getNetwork();
  const key = `${net.name}|${[...addresses].sort().join(',')}`;
  // As it is now: a look at the other network can end before this one does.
  const cached = sacScan.key === key ? { ...sacScan } : null;
  const asBefore = { records: cached ? upTo(limit, cached.records) : [], partly: true };
  try {
    const mine = new Set(addresses);
    const server = new SorobanRpc.Server(net.rpcUrl);
    const latest = await lastLedgerOf(server);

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
    // One address can stand for several nodes, and the one that knows the events can be behind: the next look goes on from there.
    let readTo = latest;
    const scan = async (startLedger: number, endLedger: number) => {
      const read = await scanWindow(server, filters, startLedger, endLedger);
      events.push(...read.events);
      readTo = Math.min(readTo, read.latestLedger);
    };
    const reads = (first: number, last: number) => scan(first, last).then(() => true, () => false);
    const missed: Stretch[] = [];
    const incremental = !!cached && cached.lastLedger > 0 && latest - cached.lastLedger < CHUNK;
    if (incremental) {
      // One small window since the last scan; on failure keep the cache and
      // DON'T advance, so the next poll retries the same span.
      if (latest > cached.lastLedger && !(await reads(cached.lastLedger + 1, latest))) return asBefore;
      // Then what was missed, while it is not older than what a scan looks at.
      // After one that fails again the others wait for the next poll.
      for (const [first, last] of cached.missed) {
        if (last <= latest - BACKSCAN_CHUNKS * CHUNK) continue;
        if (missed.length > 0 || !(await reads(first, last))) missed.push([first, last]);
      }
    } else {
      // Full backscan, newest chunk first so partial coverage keeps the most
      // recent activity. A failed chunk is asked for in halves (the RPC's cost
      // estimate varies with ledger contents), the older one only when the
      // newer one is answered.
      for (let c = 0; c < BACKSCAN_CHUNKS; c++) {
        const endLedger = latest - c * CHUNK;
        const first = Math.max(1, endLedger - CHUNK + 1);
        if (!(await reads(first, endLedger))) {
          const half = Math.max(first, endLedger - Math.floor(CHUNK / 2) + 1);
          const answered = await reads(half, endLedger);
          if (!answered) missed.push([half, endLedger]);
          if (half > first && !(answered && (await reads(first, half - 1)))) missed.push([first, half - 1]);
        }
        if (first === 1) break;
      }
    }

    const operations = operationsOf(events, mine, net.networkPassphrase);
    const fees = exchangeFees(operations, mine);
    const counted = new Set(fees.values());
    const fresh = operations.filter((op) => !counted.has(op)).flatMap((op) => rowOf(op, mine, net.name, fees.get(op)) ?? []);

    // Merge with the cache, newest first. A transaction that was read again is as it was read last.
    const again = new Set(fresh.map(({ hash }) => hash));
    const merged = [...fresh, ...(incremental && cached ? cached.records.filter(({ hash }) => !again.has(hash)) : [])];
    merged.sort((a, b) => b.timestamp - a.timestamp);

    sacScan.key = key;
    sacScan.lastLedger = readTo;
    sacScan.records = merged.slice(0, MAX_CACHED);
    sacScan.missed = missed;
    return { records: upTo(limit, sacScan.records), partly: missed.length > 0 };
  } catch {
    return asBefore;
  }
}

/** One entry of Horizon's `asset_balance_changes` on an invoke_host_function op. */
type BalanceChange = {
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  type?: string;
  from?: string;
  to?: string;
  amount?: string;
  /** The number in the address that was paid. */
  destination_muxed_id?: string;
};

/**
 * Turn a Soroban invocation into feed rows using Horizon's
 * `asset_balance_changes`. This is what makes a swap legible: the op carries
 * every leg (XLM out, USDC in, plus the router's internal hops), so an
 * invocation that both spends and receives is a SWAP rather than two unrelated
 * transfers to contract addresses nobody recognizes. The events of the same call
 * have the same legs, and lib/whatMoved makes the same rows of both.
 *
 * The first row has the operation's id. The others are "….1", since "…-1" is an event's.
 */
export function invocationToRecords(
  changes: BalanceChange[],
  mine: Set<string>,
  base: { id: string; timestamp: number; hash?: string },
  network: VeilNetworkName = getNetwork().name,
): TxRecord[] {
  const legs = changes.map((one): Operation => ({ ...one, id: base.id, type: 'payment', to_muxed_id: one.destination_muxed_id }));
  return whatMoved(legs, mine)
    .flatMap((one) => rowOf(one, mine, network) ?? [])
    .map((row, i) => ({ ...row, ...base, id: i ? `${base.id}.${i}` : base.id }));
}

type Reserve = { asset?: string; amount?: string };

/** Putting two tokens into one of Stellar's own pools, or taking them out: one row, with both sums. */
function poolMove(op: Record<string, unknown>, pool: 'in' | 'out', base: Pick<TxRecord, 'id' | 'timestamp' | 'hash'>, network: VeilNetworkName): TxRecord | null {
  const sums = (op[pool === 'in' ? 'reserves_deposited' : 'reserves_received'] as Reserve[] | undefined) ?? [];
  const [first, second] = sums.map(({ asset = 'native', amount }) => ({ amount: fmt(amount), ...namedCoin(asset, network) }));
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
    destCoin: second.coin,
  };
}

/**
 * The row of a payment, or of a move into a pool or out of it. Null for every other operation.
 *
 * A payment by way of another coin leaves as one coin and arrives as another: whoever sent it sees
 * what left, and whoever was paid sees what arrived. It is a swap only when it came back to the
 * person. The exchange's `fee` for that is part of what was given.
 */
function rowOf(op: Operation, mine: Set<string>, network: VeilNetworkName, fee?: Operation): TxRecord | null {
  const { type } = op;
  const base = { id: String(op.id), timestamp: op.created_at ? Math.floor(new Date(op.created_at).getTime() / 1000) : 0, hash: op.transaction_hash };
  if (type === 'liquidity_pool_deposit' || type === 'liquidity_pool_withdraw') return poolMove(op, type === 'liquidity_pool_deposit' ? 'in' : 'out', base, network);
  if (type !== 'payment' && !type.startsWith('path_payment')) return null;

  const sent = !!op.from && mine.has(op.from);
  const arrived = { sum: op.amount, ...namedCoin(coinFrom(op.asset_type, op.asset_code, op.asset_issuer), network) };
  const left = op.source_amount === undefined ? arrived : { sum: givenFor(op, fee), ...namedCoin(coinFrom(op.source_asset_type, op.source_asset_code, op.source_asset_issuer), network) };
  const { sum, ...coin } = sent ? left : arrived;
  const row = { ...base, amount: fmt(sum), isDust: isDustAmount(sum), ...coin, counterparty: String((sent ? op.to : op.from) ?? 'unknown') };
  if (isOwnSwap(op, mine)) {
    return {
      ...row,
      type: 'swapped',
      ...(op.through && { counterparty: op.through }),
      destAmount: fmt(arrived.sum),
      destAsset: arrived.asset,
      destCoin: arrived.coin,
      ...(fee && { exchangeFee: { amount: isDustAmount(fee.amount) ? DUST_AMOUNT_LABEL : fmt(fee.amount), asset: coin.asset } }),
    };
  }
  // The number in the address that was paid: which of the person's deposit addresses it was.
  return { ...row, type: sent ? 'sent' : 'received', ...(op.to_muxed_id != null && { numbered: String(op.to_muxed_id) }) };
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
  /** Some of what a smart wallet itself was paid and paid in the last hours could not be read. */
  partly?: boolean;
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
/** A classic page plus where each row's transaction ends, for paging. */
type ClassicActivityPage = HorizonActivityPage & {
  /** By a row's id, the paging token of the oldest operation of its transaction. */
  rowTokens: Map<string, string>;
};

/** The first `limit` rows, and what is left of the last one's transaction. */
function upTo(limit: number, rows: TxRecord[]): TxRecord[] {
  let end = limit;
  while (rows[end]?.hash && rows[end]!.hash === rows[end - 1]!.hash) end++;
  return rows.slice(0, end);
}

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

/** How many answers are read, one after the other, until there is something to tell. */
const MOST_ANSWERS = 5;

async function loadClassicActivity(
  account: string,
  mine: Set<string>,
  limit: number,
  cursor?: string,
  loud = false,
  answers = 1,
): Promise<ClassicActivityPage> {
  const { horizonUrl, name: network } = getNetwork();
  const server = new Horizon.Server(horizonUrl);
  let answer: Operation[];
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
    answer = page.records as unknown as Operation[];
  } catch (error) {
    // A first load degrades to an empty feed. An explicitly requested older
    // page must fail loudly instead: the screen keeps its rows and offers a
    // retry, rather than pretending the history ends here.
    // `loud`: whoever asked can say that it was not read, instead of "nothing yet".
    const missing = (error as { response?: { status?: number } })?.response?.status === 404;
    if (cursor || (loud && !missing)) throw error;
    return { records: [], nextCursor: null, ended: true, rowTokens: new Map() };
  }

  // An answer that is full can end inside a transaction. That one is for the next page, where it is whole.
  const last = answer[answer.length - 1]?.transaction_hash;
  const cut = answer.length < asked ? -1 : answer.findIndex((op) => op.transaction_hash === last);
  const records = cut > 0 ? answer.slice(0, cut) : answer;
  // Horizon gives the newest first.
  const fees = exchangeFees([...records].reverse(), mine);
  const counted = new Set(fees.values());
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
  let addedFrom = 0;

  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;

    if (String(r['type'] ?? '') === 'invoke_host_function') {
      const changes = (r['asset_balance_changes'] as BalanceChange[] | undefined) ?? [];
      const createdAt = String(r['created_at'] ?? '');
      out.push(...invocationToRecords(changes, mine, {
        id: String(r['id'] ?? ''),
        timestamp: createdAt ? Math.floor(new Date(createdAt).getTime() / 1000) : 0,
        hash: r['transaction_hash'] ? String(r['transaction_hash']) : undefined,
      }, network));
    } else {
      const type = String(r['type'] ?? '');
      const id = String(r['id'] ?? '');
      const hash = r['transaction_hash'] ? String(r['transaction_hash']) : undefined;
      const createdAt = String(r['created_at'] ?? '');
      const timestamp = createdAt ? Math.floor(new Date(createdAt).getTime() / 1000) : 0;

      if (type === 'create_account') {
        const sent = r['funder'] === account;
        out.push({
          id,
          type: sent ? 'sent' : 'received',
          amount: fmt(r['starting_balance'] as string),
          isDust: isDustAmount(r['starting_balance'] as string),
          asset: 'XLM',
          coin: 'native',
          counterparty: String((sent ? r['account'] : r['funder']) ?? 'unknown'),
          timestamp,
          hash,
          step: 'opened',
        });
      } else if (type === 'account_merge' && r['into'] === account) {
        const amount = await leftIn(server, id);
        if (amount !== null) {
          out.push({ id, type: 'received', amount: fmt(amount), isDust: isDustAmount(amount), asset: 'XLM', coin: 'native', counterparty: String(r['account'] ?? 'unknown'), timestamp, hash, step: 'closed' });
        }
      } else {
        // A swap has the exchange's fee in it, so the payment itself is not told besides.
        const record = counted.has(r) ? null : rowOf(r, mine, network, fees.get(r));
        if (record) out.push(record);
      }
    }

    // A page ends where a transaction ends.
    const next = records[i + 1];
    if (next && next.transaction_hash === r.transaction_hash) continue;
    if (out.length > addedFrom) {
      lastShownIndex = i;
      const token = r['paging_token'] ? String(r['paging_token']) : '';
      if (token) {
        for (let k = addedFrom; k < out.length; k++) rowTokens.set(out[k]!.id, token);
      }
      addedFrom = out.length;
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
  const ended = exhausted && answer.length < asked;
  const nextCursor =
    cursorRecord && cursorRecord['paging_token'] ? String(cursorRecord['paging_token']) : null;

  const read = { records: withVeilFees(out), nextCursor, ended, rowTokens };
  // Many operations move no money: a full answer can have nothing to tell, while there is something before it.
  if (out.length > 0 || ended || !nextCursor || answers === MOST_ANSWERS) return read;
  try {
    return await loadClassicActivity(account, mine, limit, nextCursor, loud, answers + 1);
  } catch (error) {
    if (cursor || loud) throw error;
    return read;
  }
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

  const [{ records: contractRecords, partly }, classic] = await Promise.all([
    loadContractSacActivity([...mine], limit),
    feePayer
      ? loadClassicActivity(feePayer, mine, limit, undefined, loud).then((page) => {
          onPayments?.(page.records);
          return page;
        })
      : Promise.resolve<ClassicActivityPage>({ records: [], nextCursor: null, ended: true, rowTokens: new Map() }),
  ]);

  if (contractRecords.length === 0) return { records: classic.records, nextCursor: classic.nextCursor, ended: classic.ended, partly };
  // Merge classic + contract records, deduped by tx hash. Horizon is the
  // richer source (a swap arrives as one 'swapped' row rather than a bare
  // outgoing transfer), so where both describe the same transaction Horizon's
  // version wins and the event-derived one is dropped.
  const seen = new Set(classic.records.map((r) => r.hash).filter(Boolean));
  const merged = [...classic.records, ...contractRecords.filter((r) => !r.hash || !seen.has(r.hash))].sort(
    (a, b) => b.timestamp - a.timestamp,
  );
  let kept = upTo(limit, merged);
  // Asked by identity, not by whether a row has a paging token: a classic row
  // that is already on screen must never be added a second time.
  const classicIds = new Set(classic.records.map((r) => r.id));
  if (classic.records.length > 0 && !kept.some((r) => classicIds.has(r.id))) {
    // The trim dropped every classic row. Contract rows cannot be paged, so
    // dropping one to make room would lose it for good; instead keep the newest
    // classic transaction besides. Exceeding the limit in this rare case is safe
    // because the cursor below resumes after that transaction, so older classic
    // rows still arrive on the next page and every contract row shown here stays
    // reachable on screen.
    kept = [...kept, ...upTo(1, classic.records)].sort((a, b) => b.timestamp - a.timestamp);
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
  // A fee that only the events know is told of what it was for here.
  return { records: withVeilFees(kept), nextCursor, ended, partly };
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
