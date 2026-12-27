/**
 * Loading older history pages.
 *
 * The history used to stop after one Horizon page: many operations yield no
 * feed row (trustlines, data entries, deploys), so an active wallet ran out of
 * visible history long before Horizon ran out of operations. Paging is keyed on
 * the paging token of the oldest operation seen, so pages never overlap.
 *
 * Horizon and Soroban RPC are mocked. No network, and addresses come from
 * `Keypair.random()`.
 */

import { Address, Asset, Contract, Horizon, Keypair, Networks, StrKey, rpc, xdr } from '@stellar/stellar-sdk';

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk');
  return {
    ...actual,
    Horizon: { ...actual.Horizon, Server: jest.fn() },
    rpc: { ...actual.rpc, Server: jest.fn() },
  };
});

jest.mock('../network', () => ({
  getNetwork: () => ({
    name: 'testnet',
    horizonUrl: 'https://horizon.test.invalid',
    rpcUrl: 'https://rpc.test.invalid',
    networkPassphrase: jest.requireActual('@stellar/stellar-sdk').Networks.TESTNET,
  }),
}));

jest.mock('../activity', () => ({ getFeePayerAddress: jest.fn() }));

import { getFeePayerAddress } from '../activity';
import { loadHorizonActivity, loadHorizonActivityPage } from '../horizonActivity';

const mockGetFeePayerAddress = getFeePayerAddress as unknown as jest.Mock;
const MockHorizonServer = Horizon.Server as unknown as jest.Mock;
const MockRpcServer = rpc.Server as unknown as jest.Mock;

function randomAccount(): string {
  return Keypair.random().publicKey();
}

type MockBuilder = { limit: jest.Mock; cursor: jest.Mock; call: jest.Mock };

let builder: MockBuilder;
let rpcGetEvents: jest.Mock;

/** One Horizon operation that becomes a received payment row. */
function paymentOp(id: string, pagingToken: string, account: string, other: string): Record<string, unknown> {
  return {
    id,
    paging_token: pagingToken,
    type: 'payment',
    transaction_hash: `hash-${id}`,
    created_at: '2026-01-01T00:00:00Z',
    asset_type: 'native',
    amount: '1.0000000',
    from: other,
    to: account,
  };
}

/** A classic page entry that produces no feed row at all. */
function changeTrustOp(id: string, pagingToken: string): Record<string, unknown> {
  return {
    id,
    paging_token: pagingToken,
    type: 'change_trust',
    transaction_hash: `hash-${id}`,
    created_at: '2026-01-01T00:00:00Z',
  };
}

/** A SAC `transfer` event as Soroban RPC returns it. */
function sacEvent(input: {
  id: string;
  txHash: string;
  from: string;
  to: string;
  amount: number;
  ledgerClosedAt: string;
}): Record<string, unknown> {
  return {
    id: input.id,
    txHash: input.txHash,
    contractId: new Contract(Asset.native().contractId(Networks.TESTNET)),
    topic: [
      xdr.ScVal.scvSymbol('transfer'),
      xdr.ScVal.scvAddress(new Address(input.from).toScAddress()),
      xdr.ScVal.scvAddress(new Address(input.to).toScAddress()),
      xdr.ScVal.scvSymbol('native'),
    ],
    value: xdr.ScVal.scvI128(
      new xdr.Int128Parts({
        hi: xdr.Int64.fromString('0'),
        lo: xdr.Int64.fromString(String(input.amount)),
      }),
    ),
    ledgerClosedAt: input.ledgerClosedAt,
  };
}

/** A contract (C...) address derived from a random keypair; never real. */
function contractAddress(): string {
  return StrKey.encodeContract(StrKey.decodeEd25519PublicKey(Keypair.random().publicKey()));
}

beforeEach(() => {
  const b = {} as MockBuilder;
  b.limit = jest.fn(() => b);
  b.cursor = jest.fn(() => b);
  b.call = jest.fn();
  builder = b;
  MockHorizonServer.mockImplementation(() => ({
    operations: () => ({ forAccount: () => ({ order: () => b }) }),
  }));

  rpcGetEvents = jest.fn().mockResolvedValue({ events: [], latestLedger: 5_000_000 });
  MockRpcServer.mockImplementation(() => ({
    getHealth: jest.fn().mockResolvedValue({ latestLedger: 5_000_000 }),
    getEvents: rpcGetEvents,
  }));

  mockGetFeePayerAddress.mockReset();
  mockGetFeePayerAddress.mockResolvedValue(null);
});

describe('loadHorizonActivityPage', () => {
  it('returns the paging token of the oldest operation as the cursor', async () => {
    const me = randomAccount();
    const other = randomAccount();
    builder.call.mockResolvedValue({
      records: [
        paymentOp('op-new', 'token-new', me, other),
        paymentOp('op-old', 'token-old', me, other),
      ],
    });

    const page = await loadHorizonActivityPage(me, 100);

    expect(page.records.map((r) => r.id)).toEqual(['op-new', 'op-old']);
    expect(page.nextCursor).toBe('token-old');
    expect(builder.cursor).not.toHaveBeenCalled();
  });

  it('loads the next page from that cursor, and adds no duplicate rows', async () => {
    const me = randomAccount();
    const other = randomAccount();
    builder.call.mockResolvedValueOnce({
      records: [paymentOp('op-new', 'token-new', me, other)],
    });
    const first = await loadHorizonActivityPage(me, 100);
    expect(first.nextCursor).toBe('token-new');

    builder.call.mockResolvedValueOnce({
      records: [paymentOp('op-older', 'token-older', me, other)],
    });
    const second = await loadHorizonActivityPage(me, 100, first.nextCursor!);

    expect(builder.cursor).toHaveBeenCalledWith('token-new');
    expect(second.records.map((r) => r.id)).toEqual(['op-older']);
    expect(second.nextCursor).toBe('token-older');
  });

  it('reports no older page when Horizon returns an empty page', async () => {
    const me = randomAccount();
    builder.call.mockResolvedValue({ records: [] });

    const page = await loadHorizonActivityPage(me, 100, 'token-oldest');

    expect(page.records).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  it('rejects a failed older page so the screen can offer a retry', async () => {
    const me = randomAccount();
    builder.call.mockRejectedValue(new Error('Horizon is down'));

    await expect(loadHorizonActivityPage(me, 100, 'token-old')).rejects.toThrow('Horizon is down');
  });

  it('still degrades to an empty first load when Horizon fails', async () => {
    const me = randomAccount();
    builder.call.mockRejectedValue(new Error('Horizon is down'));

    await expect(loadHorizonActivity(me, 100)).resolves.toEqual([]);
  });

  it('pages a smart wallet from Horizon alone, without rescanning RPC events', async () => {
    const feePayer = randomAccount();
    mockGetFeePayerAddress.mockResolvedValue(feePayer);
    builder.call.mockResolvedValue({ records: [] });

    const page = await loadHorizonActivityPage(contractAddress(), 100, 'token-old');

    expect(builder.cursor).toHaveBeenCalledWith('token-old');
    expect(rpcGetEvents).not.toHaveBeenCalled();
    expect(page).toEqual({ records: [], nextCursor: null, ended: true });
  });
});

/**
 * The cursor used to be the paging token of the last operation in the fetched
 * page, but the page is over-fetched and the loop stops once `limit` rows
 * exist. Every operation after that point was never shown and was skipped
 * forever — 100 visible rows out of a 200-payment page lost operations 101–200.
 */
describe('the cursor follows the last row actually shown', () => {
  it('resumes right after the cutoff when a page is longer than the limit', async () => {
    const me = randomAccount();
    const other = randomAccount();
    builder.call.mockResolvedValueOnce({
      records: [1, 2, 3, 4, 5, 6].map((n) =>
        paymentOp(`op-${n}`, `token-${n}`, me, other),
      ),
    });

    const first = await loadHorizonActivityPage(me, 3);

    expect(first.records.map((r) => r.id)).toEqual(['op-1', 'op-2', 'op-3']);
    // Not token-6: operations 4–6 were never turned into rows.
    expect(first.nextCursor).toBe('token-3');

    builder.call.mockResolvedValueOnce({
      records: [4, 5, 6].map((n) => paymentOp(`op-${n}`, `token-${n}`, me, other)),
    });
    const second = await loadHorizonActivityPage(me, 3, first.nextCursor!);

    expect(builder.cursor).toHaveBeenCalledWith('token-3');
    const ids = [...first.records, ...second.records].map((r) => r.id);
    expect(ids).toEqual(['op-1', 'op-2', 'op-3', 'op-4', 'op-5', 'op-6']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('steps over operations that produce no row without losing the ones after them', async () => {
    const me = randomAccount();
    const other = randomAccount();
    builder.call.mockResolvedValueOnce({
      records: [
        paymentOp('op-1', 'token-1', me, other),
        changeTrustOp('ct-1', 'token-ct-1'),
        paymentOp('op-2', 'token-2', me, other),
        changeTrustOp('ct-2', 'token-ct-2'),
        paymentOp('op-3', 'token-3', me, other),
      ],
    });

    const first = await loadHorizonActivityPage(me, 2);

    expect(first.records.map((r) => r.id)).toEqual(['op-1', 'op-2']);
    // The next operation in the feed after op-2 is ct-2, so resuming there
    // still reaches op-3.
    expect(first.nextCursor).toBe('token-2');

    builder.call.mockResolvedValueOnce({
      records: [changeTrustOp('ct-2', 'token-ct-2'), paymentOp('op-3', 'token-3', me, other)],
    });
    const second = await loadHorizonActivityPage(me, 2, first.nextCursor!);

    expect(builder.cursor).toHaveBeenCalledWith('token-2');
    expect(second.records.map((r) => r.id)).toEqual(['op-3']);
  });

  describe('when a full answer has nothing to tell', () => {
    /** As many operations as are asked for, from this number on. */
    const quiet = (from: number) => Array.from({ length: 12 }, (_, i) => changeTrustOp(`ct-${from + i}`, `token-${from + i}`));

    // Breaks: somebody whose newest operations moved no money is told that nothing has happened yet.
    it('reads on, from the last transaction that was whole', async () => {
      const me = randomAccount();
      const cut = paymentOp('op-12', 'token-12', me, randomAccount());
      builder.call
        .mockResolvedValueOnce({ records: [...quiet(1).slice(0, 11), cut] })
        .mockResolvedValueOnce({ records: [cut, paymentOp('op-13', 'token-13', me, randomAccount())] });

      const page = await loadHorizonActivityPage(me, 3);

      expect(builder.cursor.mock.calls).toEqual([['token-11']]);
      expect(page.records.map((r) => r.id)).toEqual(['op-12', 'op-13']);
      expect(page).toMatchObject({ nextCursor: 'token-13', ended: true });
    });

    it('stops after a few answers, and says where it was', async () => {
      let from = 1;
      builder.call.mockImplementation(async () => ({ records: quiet((from += 11) - 11) }));
      expect(await loadHorizonActivityPage(randomAccount(), 3)).toEqual({ records: [], nextCursor: 'token-55', ended: false });
      expect(builder.call).toHaveBeenCalledTimes(5);
    });

    it('says so to whoever asks when it could not read on, and to nobody else', async () => {
      const once = () => builder.call.mockResolvedValueOnce({ records: quiet(1) }).mockRejectedValueOnce(new Error('Network Error'));
      once();
      expect(await loadHorizonActivityPage(randomAccount(), 3)).toEqual({ records: [], nextCursor: 'token-11', ended: false });
      once();
      await expect(loadHorizonActivityPage(randomAccount(), 3, undefined, { loud: true })).rejects.toThrow('Network Error');
      once();
      await expect(loadHorizonActivityPage(randomAccount(), 3, 'token-0')).rejects.toThrow('Network Error');
    });
  });

  it('does not skip classic rows a smart-wallet merge trimmed away', async () => {
    const contract = contractAddress();
    const feePayer = randomAccount();
    mockGetFeePayerAddress.mockResolvedValue(feePayer);
    builder.call.mockResolvedValueOnce({
      records: [
        paymentOp('op-1', 'token-1', feePayer, contract),
        paymentOp('op-2', 'token-2', feePayer, contract),
        paymentOp('op-3', 'token-3', feePayer, contract),
      ],
    });
    rpcGetEvents.mockResolvedValue({
      events: [
        sacEvent({
          id: 'event-1',
          txHash: 'hash-event-1',
          from: feePayer,
          to: contract,
          amount: 100_000_000,
          ledgerClosedAt: '2099-01-01T00:00:00Z',
        }),
      ],
      latestLedger: 5_000_000,
    });

    const first = await loadHorizonActivityPage(contract, 3);

    // The newest three rows are the event and the two newest classic rows, so
    // op-3 was built but trimmed off the screen.
    expect(first.records.map((r) => r.id)).toEqual(['event-1', 'op-1', 'op-2']);
    // Resume after op-2 rather than past the whole classic page: op-3 must come
    // back on the next page instead of vanishing.
    expect(first.nextCursor).toBe('token-2');

    builder.call.mockResolvedValueOnce({
      records: [paymentOp('op-3', 'token-3', feePayer, contract)],
    });
    const second = await loadHorizonActivityPage(contract, 3, first.nextCursor!);

    expect(builder.cursor).toHaveBeenCalledWith('token-2');
    expect(second.records.map((r) => r.id)).toEqual(['op-3']);
  });

  it('keeps every row when a smart-wallet merge would drop all classic rows', async () => {
    const contract = contractAddress();
    const feePayer = randomAccount();
    mockGetFeePayerAddress.mockResolvedValue(feePayer);
    builder.call.mockResolvedValueOnce({
      records: [
        paymentOp('op-1', 'token-1', feePayer, contract),
        paymentOp('op-2', 'token-2', feePayer, contract),
      ],
    });
    rpcGetEvents.mockResolvedValue({
      events: ['event-1', 'event-2'].map((id, i) =>
        sacEvent({
          id,
          txHash: `hash-${id}`,
          from: feePayer,
          to: contract,
          amount: 100_000_000,
          ledgerClosedAt: `2099-01-0${2 - i}T00:00:00Z`,
        }),
      ),
      latestLedger: 5_000_000,
    });

    const first = await loadHorizonActivityPage(contract, 2);

    // Both contract events are newer than the classic rows. Making room for a
    // classic row must not replace the oldest row on screen (event-2): contract
    // rows cannot be paged, so a replaced one would never be shown again. The
    // page runs one row long instead, and the cursor still has a shown classic
    // operation to resume from.
    expect(first.records.map((r) => r.id)).toEqual(['event-1', 'event-2', 'op-1']);
    expect(first.nextCursor).toBe('token-1');

    builder.call.mockResolvedValueOnce({
      records: [paymentOp('op-2', 'token-2', feePayer, contract)],
    });
    const second = await loadHorizonActivityPage(contract, 2, first.nextCursor!);

    expect(second.records.map((r) => r.id)).toEqual(['op-2']);
    const ids = [...first.records, ...second.records].map((r) => r.id);
    expect(ids).toEqual(['event-1', 'event-2', 'op-1', 'op-2']);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('what an operation says', () => {
  const read = async (op: Record<string, unknown>) => {
    const me = randomAccount();
    builder.call.mockResolvedValueOnce({ records: [{ ...paymentOp('op-1', 'token-1', me, randomAccount()), ...op }] });
    return loadHorizonActivityPage(me, 100);
  };

  it('keeps the number of the deposit address that was paid', async () => {
    const { records } = await read({ to_muxed_id: '9007199254740993' });
    expect(records[0]).toMatchObject({ type: 'received', numbered: '9007199254740993' });
    expect((await read({})).records[0]).not.toHaveProperty('numbered');
  });

  it('reads both sums of a pool, in and out', async () => {
    const usdc = `USDC:${randomAccount()}`;
    const into = await read({ type: 'liquidity_pool_deposit', reserves_deposited: [{ asset: 'native', amount: '1.0000000' }, { asset: usdc, amount: '1.9700000' }] });
    expect(into.records[0]).toMatchObject({ type: 'sent', pool: 'in', amount: '1', asset: 'XLM', destAmount: '1.97', destAsset: 'USDC' });
    const out = await read({ type: 'liquidity_pool_withdraw', reserves_received: [{ asset: 'native', amount: '1.0000000' }, { asset: usdc, amount: '1.9700000' }] });
    expect(out.records[0]).toMatchObject({ type: 'received', pool: 'out' });
  });

  it('has one row for taking everything out of a pool, although the pool’s line is closed with it', async () => {
    const me = randomAccount();
    const both = { ...paymentOp('op-1', 'token-1', me, me), transaction_hash: 'one-transaction' };
    const closing = { ...both, id: 'op-2', paging_token: 'token-2', type: 'change_trust', asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'ab'.repeat(32), limit: '0.0000000' };
    const taking = { ...both, type: 'liquidity_pool_withdraw', reserves_received: [{ asset: 'native', amount: '1.0000000' }, { asset: `USDC:${randomAccount()}`, amount: '1.9700000' }] };
    builder.call.mockResolvedValueOnce({ records: [closing, taking] });
    const { records } = await loadHorizonActivityPage(me, 100);
    expect(records.map(({ id, pool, amount }) => [id, pool, amount])).toEqual([['op-1', 'out', '1']]);
  });

  it('knows when there is nothing older', async () => {
    expect((await read({})).ended).toBe(true);
  });

  it('says that it was not read only to whoever asks for that', async () => {
    builder.call.mockRejectedValue(new Error('Network Error'));
    expect((await loadHorizonActivityPage(randomAccount(), 25)).records).toEqual([]);
    await expect(loadHorizonActivityPage(randomAccount(), 25, undefined, { loud: true })).rejects.toThrow('Network Error');
    // An account nobody has paid yet is not a failure.
    builder.call.mockRejectedValue(Object.assign(new Error('Not Found'), { response: { status: 404 } }));
    expect((await loadHorizonActivityPage(randomAccount(), 25, undefined, { loud: true })).records).toEqual([]);
  });
});

describe('a smart wallet', () => {
  const answer = (events: unknown[], cursor: string) => ({ events, cursor, latestLedger: 5_000_000 });

  it('asks for each stretch of ledgers once when nothing is in it, although the server gives a cursor', async () => {
    mockGetFeePayerAddress.mockResolvedValue(null);
    rpcGetEvents.mockResolvedValue(answer([], 'end-of-the-stretch'));
    expect((await loadHorizonActivityPage(contractAddress(), 25)).records).toEqual([]);
    expect(rpcGetEvents).toHaveBeenCalledTimes(3);
    for (const [asked] of rpcGetEvents.mock.calls) expect(asked).toHaveProperty('startLedger');
  });

  it('goes on after a full page of events', async () => {
    const contract = contractAddress();
    mockGetFeePayerAddress.mockResolvedValue(null);
    const event = (n: number) => sacEvent({ id: `event-${n}`, txHash: `hash-event-${n}`, from: randomAccount(), to: contract, amount: 10_000_000, ledgerClosedAt: '2026-01-01T00:00:00Z' });
    rpcGetEvents
      .mockResolvedValueOnce(answer(Array.from({ length: 100 }, (_, n) => event(n)), 'after-100'))
      .mockResolvedValueOnce(answer([event(100)], 'after-101'))
      .mockResolvedValue(answer([], 'end'));
    await loadHorizonActivityPage(contract, 25);
    expect(rpcGetEvents).toHaveBeenCalledTimes(4);
    expect(rpcGetEvents.mock.calls[1]![0]).toMatchObject({ cursor: 'after-100' });
  });

  it('has a transaction as it was read last, when an answer ended inside it', async () => {
    const contract = contractAddress();
    const other = contractAddress();
    const part = { txHash: 'hash-swap', ledgerClosedAt: '2026-01-01T00:00:00Z' };
    const [gave, came] = [sacEvent({ ...part, id: '77-0', from: contract, to: other, amount: 180_000_000 }), sacEvent({ ...part, id: '77-1', from: other, to: contract, amount: 20_000_000 })];
    let sequence = 5_000_000;
    MockRpcServer.mockImplementation(() => ({ getHealth: async () => ({ latestLedger: sequence++ }), getEvents: rpcGetEvents }));
    rpcGetEvents.mockResolvedValueOnce(answer([gave], ''));
    expect((await loadHorizonActivityPage(contract, 25)).records.map(({ amount }) => amount)).toEqual(['18']);
    rpcGetEvents.mockResolvedValueOnce(answer([gave, came], ''));
    expect((await loadHorizonActivityPage(contract, 25)).records.map(({ amount }) => amount)).toEqual(['16']);
  });

  describe('when the node does not give all of its events', () => {
    const LATEST = 5_000_000;
    /** Which ledgers it gives none for, from the first to the last, and the ledger of the one event that it has. */
    let refuses: (first: number, last: number) => boolean;
    let inLedger: number;
    let contract: string;
    const look = async () => {
      rpcGetEvents.mockClear();
      const { records, partly } = await loadHorizonActivityPage(contract, 25, undefined, { loud: true });
      return { rows: records.map(({ id }) => id), partly: !!partly, asked: rpcGetEvents.mock.calls.length };
    };
    beforeEach(() => {
      contract = contractAddress();
      const event = sacEvent({ id: 'event-1', txHash: 'hash-event-1', from: randomAccount(), to: contract, amount: 250_000_000, ledgerClosedAt: '2026-01-01T00:00:00Z' });
      rpcGetEvents.mockImplementation(async ({ startLedger, endLedger }: { startLedger: number; endLedger: number }) => {
        if (refuses(startLedger, endLedger - 1)) throw new Error('Request failed with status code 503');
        return answer(startLedger <= inLedger && inLedger < endLedger ? [event] : [], 'end');
      });
    });

    it.each([600, 2_000, 8_000])('says so, and asks for them again until it has them (%s ledgers ago)', async (ago) => {
      [inLedger, refuses] = [LATEST - ago, () => true];
      expect(await look()).toMatchObject({ rows: [], partly: true });
      // One that is refused is enough: the others wait for the next look.
      expect(await look()).toEqual({ rows: [], partly: true, asked: 1 });
      refuses = () => false;
      expect(await look()).toMatchObject({ rows: ['event-1'], partly: false });
      expect(await look()).toEqual({ rows: ['event-1'], partly: false, asked: 0 });
    });

    it('reads them all from a node that gives fewer ledgers at once', async () => {
      [inLedger, refuses] = [LATEST - 2_000, (first, last) => last - first >= 1_450];
      expect(await look()).toMatchObject({ rows: ['event-1'], partly: false });
    });

    it('has what the others hold, and says that one part is missing', async () => {
      [inLedger, refuses] = [LATEST - 600, (first) => first < LATEST - 6_000];
      expect(await look()).toMatchObject({ rows: ['event-1'], partly: true });
    });

    it('says so when it does not answer at all', async () => {
      MockRpcServer.mockImplementation(() => ({ getHealth: async () => Promise.reject(new Error('no')), getLatestLedger: async () => Promise.reject(new Error('no')), getEvents: rpcGetEvents }));
      expect(await look()).toMatchObject({ rows: [], partly: true });
    });
  });

  it('hands over the payments of the spending account while the events are still read', async () => {
    const contract = contractAddress();
    const feePayer = randomAccount();
    mockGetFeePayerAddress.mockResolvedValue(feePayer);
    builder.call.mockResolvedValue({ records: [paymentOp('op-1', 'token-1', feePayer, randomAccount())] });
    let answerEvents: (of: unknown) => void = () => undefined;
    rpcGetEvents.mockReturnValueOnce(new Promise((ok) => (answerEvents = ok)));
    const heard = jest.fn();
    const whole = loadHorizonActivityPage(contract, 25, undefined, { onPayments: heard });
    await new Promise((ok) => setTimeout(ok, 5));
    expect(heard.mock.calls.map(([records]) => records.map((r: { id: string }) => r.id))).toEqual([['op-1']]);
    answerEvents(answer([sacEvent({ id: 'event-1', txHash: 'hash-event-1', from: randomAccount(), to: contract, amount: 10_000_000, ledgerClosedAt: '2026-01-02T00:00:00Z' })], 'end'));
    expect((await whole).records.map((r) => r.id)).toEqual(['event-1', 'op-1']);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
