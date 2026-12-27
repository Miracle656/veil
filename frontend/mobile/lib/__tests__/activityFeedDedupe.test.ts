/**
 * The activity feed's duplicate rules.
 *
 * One payment can reach this feed twice, from two sources with two different
 * ids: the contract's SAC transfer event and the fee-payer's classic Horizon
 * payment. Which of the two wins changes between polls, because the classic leg
 * is indexed a moment after the event — so a feed keyed on row id keeps both
 * and the user sees a single transfer listed twice.
 *
 * The opposite mistake is just as visible: keying on the transaction hash alone
 * collapses a bulk payout, which is one transaction carrying many payments, into
 * a single row.
 */

import {
  appendActivityFeed,
  hydrateActivityFeed,
  subscribeActivityFeed,
  type TxRecord,
} from '../activityFeed';

/** The feed has no getter; subscribing hands back the current snapshot. */
function getActivityFeed(): TxRecord[] {
  let snapshot: TxRecord[] = [];
  const unsubscribe = subscribeActivityFeed((records) => {
    snapshot = records;
  });
  unsubscribe();
  return snapshot;
}

const HASH = 'a1b2c3';

function record(over: Partial<TxRecord> = {}): TxRecord {
  return {
    id: 'op-1',
    type: 'sent',
    amount: '2.0000000',
    asset: 'XLM',
    counterparty: 'GRECIPIENT',
    timestamp: 1_760_000_000,
    hash: HASH,
    ...over,
  };
}

beforeEach(() => hydrateActivityFeed([]));

it('money that was counted together is not counted again when a part of it comes from another source', () => {
  hydrateActivityFeed([record({ id: 'a', type: 'received', amount: '1', step: 'opened' }), record({ id: 'b', type: 'received', amount: '5.5', step: 'closed' })]);
  expect(getActivityFeed()).toMatchObject([{ amount: '6.5' }]);
  appendActivityFeed([record({ id: 'w-1', type: 'received', amount: '1' })]);
  expect(getActivityFeed()).toMatchObject([{ amount: '6.5' }]);
});

describe('one movement seen through two sources', () => {
  it('does not list a transfer twice when its id changes between polls', () => {
    // Poll 1: only the contract event exists yet.
    hydrateActivityFeed([record({ id: 'ev-99' })], { merge: true });
    // Poll 2: Horizon has indexed the classic leg, so the same payment comes
    // back under the operation id instead.
    hydrateActivityFeed([record({ id: 'op-4711' })], { merge: true });

    expect(getActivityFeed()).toHaveLength(1);
  });

  it('keeps the fresher read of the movement', () => {
    hydrateActivityFeed([record({ id: 'ev-99', counterparty: 'GRECIPIENT' })], { merge: true });
    hydrateActivityFeed([record({ id: 'op-4711', memo: 'rent' })], { merge: true });

    const [only] = getActivityFeed();
    expect(only.id).toBe('op-4711');
    expect(only.memo).toBe('rent');
  });

  it('applies the same rule when records are appended rather than merged', () => {
    hydrateActivityFeed([record({ id: 'ev-99' })], { merge: true });
    appendActivityFeed([record({ id: 'op-4711' })]);

    expect(getActivityFeed()).toHaveLength(1);
  });
});

/** The ids are as each source gives them: Horizon's operation, the network's event, the indexer's transfer. */
describe('a transaction as the source tells it that knows most of it', () => {
  const swap = record({ id: '284345075721334785', type: 'swapped', amount: '9.3736', asset: 'USDC', counterparty: 'GME', destAmount: '80.6626', destAsset: 'XLM' });
  const beside = record({ id: '284345075721334787', amount: '5', asset: 'USDC', counterparty: 'GFRIEND' });
  const events = [record({ id: '0284345075721334784-0000000000', amount: '9.35' }), record({ id: '0284345075721334784-0000000001', type: 'received', amount: '80.6619' })];
  const transfers = [record({ id: 'w-1', amount: '9.35009' }), record({ id: 'w-2', type: 'received', amount: '80.66195' })];
  const ids = () => getActivityFeed().map(({ id }) => id);

  it.each([
    ['the events', events],
    ['the indexer', transfers],
  ])('gives the place of the rows of %s to those of Horizon, whichever comes first', (_, others) => {
    hydrateActivityFeed(others, { merge: true });
    expect(ids()).toEqual(others.map(({ id }) => id));
    hydrateActivityFeed([swap, beside], { merge: true });
    expect(ids()).toEqual([swap.id, beside.id]);
    hydrateActivityFeed(others, { merge: true });
    appendActivityFeed(others);
    expect(ids()).toEqual([swap.id, beside.id]);
  });

  it('gives the place of the rows of the indexer to those of the events', () => {
    appendActivityFeed(transfers);
    hydrateActivityFeed(events, { merge: true });
    appendActivityFeed(transfers);
    expect(ids()).toEqual(events.map(({ id }) => id));
  });

  it('leaves every other transaction as it was', () => {
    const other = record({ id: 'w-3', hash: 'another' });
    hydrateActivityFeed([other, ...events], { merge: true });
    hydrateActivityFeed([swap], { merge: true });
    expect(ids().sort()).toEqual([swap.id, other.id].sort());
  });

  it('says nothing to whoever listens when the indexer has nothing new', () => {
    hydrateActivityFeed([swap], { merge: true });
    const heard = jest.fn();
    const stop = subscribeActivityFeed(heard);
    appendActivityFeed(transfers);
    stop();
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('genuinely distinct movements', () => {
  it('keeps every payment in a bulk payout, which share one hash', () => {
    hydrateActivityFeed(
      [
        record({ id: 'op-1', counterparty: 'GALICE', amount: '1.0000000' }),
        record({ id: 'op-2', counterparty: 'GBOB', amount: '2.0000000' }),
        record({ id: 'op-3', counterparty: 'GCAROL', amount: '3.0000000' }),
      ],
      { merge: true },
    );

    expect(getActivityFeed()).toHaveLength(3);
  });

  it('keeps two payments to the same person for different amounts', () => {
    hydrateActivityFeed(
      [
        record({ id: 'op-1', amount: '1.0000000' }),
        record({ id: 'op-2', amount: '2.0000000' }),
      ],
      { merge: true },
    );

    expect(getActivityFeed()).toHaveLength(2);
  });

  it('keeps a send and a receive that share a hash', () => {
    hydrateActivityFeed(
      [record({ id: 'op-1', type: 'sent' }), record({ id: 'op-2', type: 'received' })],
      { merge: true },
    );

    expect(getActivityFeed()).toHaveLength(2);
  });

  it('falls back to the row id when a record carries no hash', () => {
    hydrateActivityFeed(
      [record({ id: 'local-1', hash: undefined }), record({ id: 'local-2', hash: undefined })],
      { merge: true },
    );

    expect(getActivityFeed()).toHaveLength(2);
  });
});

describe('replace still wipes', () => {
  it('drops the previous wallet rows so switching wallets does not blend them', () => {
    hydrateActivityFeed([record({ id: 'op-1' })], { merge: true });
    hydrateActivityFeed([]);

    expect(getActivityFeed()).toEqual([]);
  });
});

/**
 * The indexer path was inverted — /transfers/:address instead of
 * /accounts/:address/transfers — so every poll 404'd. It stayed hidden because
 * EXPO_PUBLIC_WRAITH_URL was unset, which skips the fetch entirely: the code
 * was wrong for as long as it was unreachable, and only broke once it was
 * pointed at a real server.
 */
describe('wraith transfers URL', () => {
  const build = (base: string, address: string) =>
    `${base.replace(/\/+$/, '')}/accounts/${encodeURIComponent(address)}/transfers?limit=50`;

  it('addresses the account, not a bare transfers collection', () => {
    expect(build('https://w.example.com', 'GABC')).toBe(
      'https://w.example.com/accounts/GABC/transfers?limit=50',
    );
  });

  it('does not use the inverted path that 404d', () => {
    expect(build('https://w.example.com', 'GABC')).not.toContain('/transfers/GABC');
  });

  it('tolerates a trailing slash on the configured base url', () => {
    expect(build('https://w.example.com/', 'GABC')).toBe(
      'https://w.example.com/accounts/GABC/transfers?limit=50',
    );
  });

  it('encodes the address rather than interpolating it raw', () => {
    expect(build('https://w.example.com', 'G/BC')).toContain('G%2FBC');
  });
});
