/**
 * The history-row builder.
 *
 * `horizonActivity.ts` decides what every row in the history says — sent or
 * received, which asset, how much — and whether two legs are really one swap.
 * Every bug in its comments was a row that lied to the user: a USDC movement
 * labelled XLM, a swap shown as two unrelated transfers, a confirmed spend that
 * never appeared. These tests pin the behaviour that replaced them.
 *
 * Horizon's operations feed and Soroban RPC's event store are both mocked.
 * Nothing here touches the network, and every address is generated in the
 * test — the wallet this code serves holds real money.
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

import { BLEND_TEST_USDC_ISSUER, EURC_TESTNET_ISSUER, USDC_TESTNET_ISSUER } from '../../shared/lib/assets';
import { getFeePayerAddress } from '../activity';
import { invocationToRecords, loadHorizonActivity } from '../horizonActivity';

const mockGetFeePayerAddress = getFeePayerAddress as unknown as jest.Mock;
const MockHorizonServer = Horizon.Server as unknown as jest.Mock;
const MockRpcServer = rpc.Server as unknown as jest.Mock;

/** A random classic (G...) account. Never a real one. */
function randomAccount(): string {
  return Keypair.random().publicKey();
}

/** A random contract (C...) address derived from a random keypair. */
function randomContract(): string {
  return StrKey.encodeContract(StrKey.decodeEd25519PublicKey(Keypair.random().publicKey()));
}

/** The ScVal a Stellar Asset Contract puts in a transfer event's topic slot. */
function sacAddress(address: string): xdr.ScVal {
  return xdr.ScVal.scvAddress(new Address(address).toScAddress());
}

function i128(amount: number): xdr.ScVal {
  return xdr.ScVal.scvI128(
    new xdr.Int128Parts({ hi: xdr.Int64.fromString('0'), lo: xdr.Int64.fromString(String(amount)) }),
  );
}

let horizonCall: jest.Mock;
let rpcGetEvents: jest.Mock;

beforeEach(() => {
  horizonCall = jest.fn();
  MockHorizonServer.mockImplementation(() => ({
    operations: () => ({
      forAccount: () => ({ order: () => ({ limit: () => ({ call: horizonCall }) }) }),
    }),
  }));

  rpcGetEvents = jest.fn().mockResolvedValue({ events: [], latestLedger: 5_000_000 });
  MockRpcServer.mockImplementation(() => ({
    getHealth: jest.fn().mockResolvedValue({ latestLedger: 5_000_000 }),
    getEvents: rpcGetEvents,
  }));

  mockGetFeePayerAddress.mockReset();
  mockGetFeePayerAddress.mockResolvedValue(null);
});

// ── invocationToRecords ─────────────────────────────────────────────────────

describe('invocationToRecords', () => {
  const base = { id: 'op-1', timestamp: 1_760_000_000, hash: 'a1b2c3' };

  it('turns a spend into a sent row carrying the moved asset', () => {
    const contract = randomContract();
    const feePayer = randomAccount();
    const recipient = randomAccount();
    const [row, ...others] = invocationToRecords(
      [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_TESTNET_ISSUER, from: contract, to: recipient, amount: '25.0000000' }],
      new Set([contract, feePayer]),
      base,
    );
    expect(row).toEqual({ ...base, type: 'sent', amount: '25', isDust: false, asset: 'USDC', coin: `USDC:${USDC_TESTNET_ISSUER}`, counterparty: recipient });
    expect(others).toEqual([]);
  });

  it('turns a receipt into a received row', () => {
    const contract = randomContract();
    const sender = randomAccount();
    const [row, ...others] = invocationToRecords(
      [{ asset_type: 'native', from: sender, to: contract, amount: '2.5000000' }],
      new Set([contract]),
      base,
    );
    expect(row).toEqual({ ...base, type: 'received', amount: '2.5', isDust: false, asset: 'XLM', coin: 'native', counterparty: sender });
    expect(others).toEqual([]);
  });

  it('collapses a swap with router hops in between into one swapped row', () => {
    const contract = randomContract();
    const routerA = randomContract();
    const routerB = randomContract();
    const [row, ...others] = invocationToRecords(
      [
        // We send XLM to the router.
        { asset_type: 'native', from: contract, to: routerA, amount: '10.0000000' },
        // The router hops between its own pools — none of our business.
        { asset_type: 'native', from: routerA, to: routerB, amount: '9.9000000' },
        // We receive USDC back from the router.
        { asset_type: 'credit_alphanum4', asset_code: 'USDC', from: routerB, to: contract, amount: '4.2500000' },
      ],
      new Set([contract]),
      base,
    );
    expect(row).toMatchObject({
      type: 'swapped',
      amount: '10',
      asset: 'XLM',
      counterparty: routerB,
      destAmount: '4.25',
      destAsset: 'USDC',
    });
    expect(others).toEqual([]);
  });

  it('gives each row an id of its own, which is not one of the events', () => {
    const contract = randomContract();
    const rows = invocationToRecords(
      ['USDC', 'AQUA', 'KALE'].map((asset_code) => ({ asset_type: 'credit_alphanum4', asset_code, from: contract, to: randomContract(), amount: '1.0000000' })),
      new Set([contract]),
      { ...base, id: '77' },
    );
    expect(rows.map(({ id, asset, hash }) => [id, asset, hash])).toEqual([['77', 'USDC', base.hash], ['77.1', 'AQUA', base.hash], ['77.2', 'KALE', base.hash]]);
  });

  it('has nothing to tell when nothing of ours moved', () => {
    const routerA = randomContract();
    const routerB = randomContract();
    const [row, ...others] = invocationToRecords(
      [{ asset_type: 'native', from: routerA, to: routerB, amount: '1.0000000' }],
      new Set([randomContract()]),
      base,
    );
    expect([row, ...others]).toEqual([undefined]);
  });

  it('ignores a leg between two of our own addresses', () => {
    const contract = randomContract();
    const feePayer = randomAccount();
    const sender = randomAccount();
    const [row, ...others] = invocationToRecords(
      [
        // Moving funds between our own contract and our own fee payer is not a
        // payment to anybody.
        { asset_type: 'native', from: contract, to: feePayer, amount: '3.0000000' },
        { asset_type: 'native', from: sender, to: contract, amount: '1.0000000' },
      ],
      new Set([contract, feePayer]),
      base,
    );
    expect(row).toMatchObject({ type: 'received', amount: '1', counterparty: sender });
    expect(others).toEqual([]);
  });
});

// ── Classic Horizon operations, through loadHorizonActivity ─────────────────

describe('classic operations', () => {
  it('maps a payment in both directions', async () => {
    const me = randomAccount();
    const other = randomAccount();
    horizonCall.mockResolvedValueOnce({
      records: [
        {
          id: 'op-out',
          type: 'payment',
          transaction_hash: 'hash-out',
          created_at: '2026-01-01T00:00:00Z',
          asset_type: 'native',
          amount: '10.0000000',
          from: me,
          to: other,
        },
      ],
    });
    const [sent] = await loadHorizonActivity(me, 10);
    expect(sent).toMatchObject({
      id: 'op-out',
      type: 'sent',
      amount: '10',
      asset: 'XLM',
      counterparty: other,
      hash: 'hash-out',
    });

    horizonCall.mockResolvedValueOnce({
      records: [
        {
          id: 'op-in',
          type: 'payment',
          transaction_hash: 'hash-in',
          created_at: '2026-01-02T00:00:00Z',
          asset_type: 'credit_alphanum4',
          asset_code: 'USDC',
          amount: '12.0000000',
          from: other,
          to: me,
        },
      ],
    });
    const [received] = await loadHorizonActivity(me, 10);
    expect(received).toMatchObject({
      id: 'op-in',
      type: 'received',
      amount: '12',
      asset: 'USDC',
      counterparty: other,
    });
  });

  it('maps create_account in both directions', async () => {
    const me = randomAccount();
    const other = randomAccount();
    horizonCall.mockResolvedValueOnce({
      records: [
        {
          id: 'op-create-out',
          type: 'create_account',
          transaction_hash: 'hash-create-out',
          created_at: '2026-01-01T00:00:00Z',
          funder: me,
          account: other,
          starting_balance: '5.0000000',
        },
      ],
    });
    const [sent] = await loadHorizonActivity(me, 10);
    expect(sent).toMatchObject({
      type: 'sent',
      amount: '5',
      asset: 'XLM',
      counterparty: other,
    });

    horizonCall.mockResolvedValueOnce({
      records: [
        {
          id: 'op-create-in',
          type: 'create_account',
          transaction_hash: 'hash-create-in',
          created_at: '2026-01-02T00:00:00Z',
          funder: other,
          account: me,
          starting_balance: '7.0000000',
        },
      ],
    });
    const [received] = await loadHorizonActivity(me, 10);
    expect(received).toMatchObject({
      type: 'received',
      amount: '7',
      asset: 'XLM',
      counterparty: other,
    });
  });

  describe('one movement, one row', () => {
    const [me, link] = [randomAccount(), randomAccount()];
    const op = (id: string, more: Record<string, unknown>) => ({ id, transaction_hash: 'one', created_at: '2026-01-01T00:00:00Z', ...more });
    const opened = (starting_balance: string, to = link) => op('open', { type: 'create_account', funder: to === link ? me : link, account: to, starting_balance });
    const usdc = (from: string, to: string) => op('pay', { type: 'payment', from, to, amount: '5.0000000', asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_TESTNET_ISSUER });
    const closed = op('close', { type: 'account_merge', account: link, into: me });
    const rows = async (records: unknown[], left = '3.4999400') => {
      horizonCall.mockResolvedValueOnce({ records });
      const effects = { call: async () => ({ records: [{ type: 'account_removed' }, { type: 'account_credited', amount: left }] }) };
      MockHorizonServer.mockImplementation(() => ({
        operations: () => ({ forAccount: () => ({ order: () => ({ limit: () => ({ call: horizonCall }) }) }) }),
        effects: () => ({ forOperation: () => effects }),
      }));
      return loadHorizonActivity(me, 10);
    };

    it('money put into a link: the coin, with the XLM beside it', async () =>
      expect(await rows([usdc(me, link), opened('3.5000000')])).toMatchObject([{ type: 'sent', amount: '5', asset: 'USDC', destAmount: '3.5', destAsset: 'XLM', counterparty: link }]));
    it('money that came from one: the coin, with what was left in the account it closed', async () =>
      expect(await rows([{ ...closed, id: 'close-1' }, usdc(link, me), opened('1.5000000', me)], '1.9999400')).toMatchObject([{ type: 'received', amount: '5', asset: 'USDC', destAmount: '3.4999', destAsset: 'XLM', counterparty: link }]));
    it('XLM alone is counted together', async () =>
      expect(await rows([{ ...closed, id: 'close-2' }, opened('1.0000000', me)], '5.4999700')).toMatchObject([{ type: 'received', amount: '6.5', asset: 'XLM' }]));
    it('XLM keeps a row of its own beside a coin that Veil does not know', async () =>
      expect(await rows([{ ...closed, id: 'close-3' }, { ...usdc(link, me), asset_issuer: randomAccount() }])).toMatchObject([{ type: 'received', amount: '3.4999', asset: 'XLM' }, { type: 'received', amount: '5', unknown: true }]));
    it('two payments to one person in one transaction stay two', async () =>
      expect(await rows([usdc(me, link), { ...usdc(me, link), id: 'pay-2', asset_code: undefined, asset_type: 'native' }])).toHaveLength(2));
  });

  describe('the coin of a row', () => {
    const [me, other, issuer] = [randomAccount(), randomAccount(), randomAccount()];
    const [KALE, USDC] = [`KALE:${issuer}`, `USDC:${USDC_TESTNET_ISSUER}`];
    const credit = (coin: string, prefix = '') => ({ [`${prefix}asset_type`]: 'credit_alphanum4', [`${prefix}asset_code`]: coin.split(':')[0], [`${prefix}asset_issuer`]: coin.split(':')[1] });
    const read = async (operation: Record<string, unknown>) => {
      horizonCall.mockResolvedValueOnce({ records: [{ id: `op-${operation.type}`, transaction_hash: 'one', created_at: '2026-01-01T00:00:00Z', amount: '2.0000000', ...operation }] });
      MockHorizonServer.mockImplementation(() => ({
        operations: () => ({ forAccount: () => ({ order: () => ({ limit: () => ({ call: horizonCall }) }) }) }),
        effects: () => ({ forOperation: () => ({ call: async () => ({ records: [{ type: 'account_credited', amount: '1.0000000' }] }) }) }),
      }));
      const [row] = await loadHorizonActivity(me, 10);
      return row;
    };

    it('is its code and its issuer together, however it moved', async () => {
      expect(await read({ type: 'payment', from: other, to: me, ...credit(KALE) })).toMatchObject({ type: 'received', coin: KALE });
      const byAnother = { type: 'path_payment_strict_send', source_amount: '9.0000000', ...credit(KALE, 'source_'), ...credit(USDC) };
      expect(await read({ ...byAnother, from: me, to: other })).toMatchObject({ type: 'sent', coin: KALE });
      expect(await read({ ...byAnother, from: other, to: me })).toMatchObject({ type: 'received', coin: USDC });
      expect(await read({ ...byAnother, from: me, to: me })).toMatchObject({ type: 'swapped', coin: KALE, destCoin: USDC });
      expect(await read({ type: 'invoke_host_function', asset_balance_changes: [{ from: other, to: me, amount: '2.0000000', ...credit(KALE) }] })).toMatchObject({ type: 'received', coin: KALE });
      const reserves = [{ asset: 'native', amount: '1.0000000' }, { asset: KALE, amount: '7.0000000' }];
      expect(await read({ type: 'liquidity_pool_deposit', reserves_deposited: reserves })).toMatchObject({ pool: 'in', coin: 'native', destCoin: KALE });
      expect(await read({ type: 'liquidity_pool_withdraw', reserves_received: [...reserves].reverse() })).toMatchObject({ pool: 'out', coin: KALE, destCoin: 'native' });
      expect(await read({ type: 'create_account', funder: other, account: me, starting_balance: '3.0000000' })).toMatchObject({ type: 'received', coin: 'native' });
      expect(await read({ type: 'account_merge', account: other, into: me })).toMatchObject({ type: 'received', coin: 'native' });
    });

    it.each([
      ['Circle’s dollars', 'USDC', USDC_TESTNET_ISSUER],
      ['Blend’s dollars', 'USDC', BLEND_TEST_USDC_ISSUER],
      ['Circle’s euros', 'EURC', EURC_TESTNET_ISSUER],
    ])('keeps its name on the test network when Veil offers it there: %s', async (_, code, from) => {
      const row = await read({ type: 'payment', from: other, to: me, ...credit(`${code}:${from}`) });
      expect([row.asset, row.unknown]).toEqual([code, undefined]);
    });

    it('is not known on the test network either when somebody else made it', async () => {
      expect(await read({ type: 'payment', from: other, to: me, ...credit(`USDC:${issuer}`) })).toMatchObject({ asset: 'USDC', unknown: true });
    });
  });

  // A payment by way of another coin has two sums: what left whoever paid, and what arrived.
  it.each(['path_payment_strict_send', 'path_payment_strict_receive'])(
    'says of a %s to somebody what left, of one from somebody what arrived, and of one to oneself that it is a swap',
    async (type) => {
      const me = randomAccount();
      const other = randomAccount();
      const base = {
        type,
        created_at: '2026-01-01T00:00:00Z',
        source_asset_type: 'native',
        source_amount: '10.0000000',
        asset_type: 'credit_alphanum4',
        asset_code: 'USDC',
        amount: '4.0000000',
      };
      const read = async (id: string, from: string, to: string, more = {}) => {
        horizonCall.mockResolvedValueOnce({ records: [{ ...base, id, transaction_hash: `hash-${id}`, from, to, ...more }] });
        const [row] = await loadHorizonActivity(me, 10);
        return row;
      };

      const sent = await read('op-path-out', me, other);
      expect(sent).toMatchObject({ type: 'sent', amount: '10', asset: 'XLM', counterparty: other });
      expect(sent).not.toHaveProperty('destAmount');

      const received = await read('op-path-in', other, me, { to_muxed_id: '7' });
      expect(received).toMatchObject({ type: 'received', amount: '4', asset: 'USDC', counterparty: other, numbered: '7' });
      expect(received).not.toHaveProperty('destAmount');

      expect(await read('op-path-self', me, me)).toMatchObject({ type: 'swapped', amount: '10', asset: 'XLM', destAmount: '4', destAsset: 'USDC' });
    },
  );

  it('returns an empty list instead of throwing when Horizon fails', async () => {
    horizonCall.mockRejectedValue(new Error('Horizon is down'));
    await expect(loadHorizonActivity(randomAccount(), 10)).resolves.toEqual([]);
  });
});

// ── Smart wallet: two sources describing one transaction ────────────────────

describe('smart wallet sources', () => {
  it('keeps the Horizon row when both sources describe the same transaction', async () => {
    const contract = randomContract();
    const feePayer = randomAccount();
    const router = randomContract();
    const hash = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
    mockGetFeePayerAddress.mockResolvedValue(feePayer);

    // Horizon: the invocation carries the full swap, so it is the richer row.
    horizonCall.mockResolvedValue({
      records: [
        {
          id: 'horizon-op-1',
          type: 'invoke_host_function',
          transaction_hash: hash,
          created_at: '2026-01-01T00:00:00Z',
          asset_balance_changes: [
            { asset_type: 'native', from: feePayer, to: router, amount: '10.0000000' },
            { asset_type: 'credit_alphanum4', asset_code: 'USDC', from: router, to: contract, amount: '4.0000000' },
          ],
        },
      ],
    });

    // RPC: the same transaction's SAC transfer event, which knows only one leg.
    rpcGetEvents.mockResolvedValue({
      events: [
        {
          id: 'event-1',
          txHash: hash,
          contractId: new Contract(Asset.native().contractId(Networks.TESTNET)),
          topic: [
            xdr.ScVal.scvSymbol('transfer'),
            sacAddress(feePayer),
            sacAddress(router),
            xdr.ScVal.scvSymbol('native'),
          ],
          value: i128(100_000_000),
          ledgerClosedAt: '2026-01-01T00:00:00Z',
        },
      ],
      latestLedger: 5_000_000,
    });

    const rows = await loadHorizonActivity(contract, 20);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'horizon-op-1', type: 'swapped', asset: 'XLM', destAsset: 'USDC' });
  });
});
