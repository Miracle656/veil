/**
 * The deposit hash has to survive leaving the screen, or a returning screen
 * offers the same payment a second time. These pin the new record, both older
 * stored shapes, and that forgetting the order clears all of it.
 */

const store: Record<string, string> = {};

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async (k: string) => store[k] ?? null),
  setItem: jest.fn(async (k: string, v: string) => {
    store[k] = v;
  }),
  removeItem: jest.fn(async (k: string) => {
    delete store[k];
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const offramp = require('../offramp') as typeof import('../offramp');

const ORDER_KEY = 'veil_offramp_active_order';

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
});

describe('the active cash-out order', () => {
  it('has nothing to report when nothing is in flight', async () => {
    await expect(offramp.activeOrder()).resolves.toBeNull();
  });

  it('saves the deposit hash beside the order once it is paid', async () => {
    await offramp.rememberActiveOrder('ofr_abc', 'tx_hash_123');
    await expect(offramp.activeOrder()).resolves.toEqual({
      id: 'ofr_abc',
      payHash: 'tx_hash_123',
    });
  });

  it('stores an unpaid order without a hash', async () => {
    await offramp.rememberActiveOrder('ofr_unpaid');
    await expect(offramp.activeOrder()).resolves.toEqual({ id: 'ofr_unpaid' });
  });

  it('reads an order stored as a bare id, from before the record was JSON', async () => {
    store[ORDER_KEY] = 'ofr_old_style';
    await expect(offramp.activeOrder()).resolves.toEqual({ id: 'ofr_old_style' });
    await expect(offramp.activeOrderId()).resolves.toBe('ofr_old_style');
  });

  it('reads a paid order stored before payHash existed', async () => {
    store[ORDER_KEY] = JSON.stringify({ id: 'ofr_no_hash' });
    await expect(offramp.activeOrder()).resolves.toEqual({ id: 'ofr_no_hash' });
  });

  it('still gives callers that only want the id', async () => {
    await offramp.rememberActiveOrder('ofr_id_only', 'tx_hash_456');
    await expect(offramp.activeOrderId()).resolves.toBe('ofr_id_only');
  });

  it('clears the id and the hash when the order is forgotten', async () => {
    await offramp.rememberActiveOrder('ofr_done', 'tx_hash_789');
    await offramp.forgetActiveOrder();
    await expect(offramp.activeOrder()).resolves.toBeNull();
    await expect(offramp.activeOrderId()).resolves.toBeNull();
  });
});
