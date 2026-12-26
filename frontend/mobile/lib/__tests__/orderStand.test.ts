import { isPurchaseOver, purchaseStand } from '../orderStand';

describe('how a purchase stands, by the word of the server', () => {
  it.each([
    ['Settled in treasury (completed)', 'done'],
    ['Settled in treasury', 'done'],
    ['settled', 'done'],
    ['disbursed (completed)', 'done'],
    ['completed', 'done'],
    ['success', 'done'],
    ['delivered', 'done'],
    ['refund_pending', 'returning'],
    ['refunding', 'returning'],
    ['reversal_pending', 'returning'],
    ['refunded (failed)', 'returned'],
    ['cancel_requested', 'cancelling'],
    ['cancelled (failed)', 'failed'],
    ['failed', 'failed'],
    ['failed: biller rejected the number', 'failed'],
    ['timeout', 'failed'],
    ['expired (timeout)', 'failed'],
    ['initiated', 'waiting'],
    ['pending', 'waiting'],
    ['settlement_pending', 'moving'],
    ['processing', 'moving'],
    ['incomplete', 'moving'],
    ['a word nobody knows', 'moving'],
    ['', 'moving'],
    ['refund completed', 'returned'],
    ['refund_failed', 'failed'],
    ['failed: number not found', 'failed'],
  ])('%s is %s', (status, stand) => {
    expect(purchaseStand(status)).toBe(stand);
  });

  it('is over when it was delivered or the money came back, and a failed one only when nothing was paid', () => {
    expect(isPurchaseOver('done', true)).toBe(true);
    expect(isPurchaseOver('returned', true)).toBe(true);
    expect(isPurchaseOver('failed', false)).toBe(true);
    expect(isPurchaseOver('failed', true)).toBe(false);
    for (const stand of ['waiting', 'moving', 'returning', 'cancelling'] as const) expect(isPurchaseOver(stand, false)).toBe(false);
  });
});
