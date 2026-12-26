import { cashOutStand, hasUsdc, isCashOutOver, isPaidFor } from '../cashOutOrderState';

const at = (status: string) => cashOutStand(status);

describe('how a cash-out stands, from the word of the server', () => {
  it('only "settled" says that the naira are in the account', () => {
    expect(at('settled')).toBe('paid');
    expect(at('SETTLED')).toBe('paid');
    for (const word of ['disbursed', 'order.completed', 'completed', 'Settled in treasury', 'disbursed, settled']) expect(at(word)).toBe('sent');
  });

  it.each(['disbursed', 'completed', 'Settled in treasury'])('goes on asking after "%s"', (word) => {
    expect(isCashOutOver(at(word), true)).toBe(false);
    expect(isCashOutOver(at(word), false)).toBe(false);
  });

  it.each(['refund_pending', 'awaiting_refund', 'refund requested', 'refund initiated', 'reversal_pending', 'refunding'])('"%s" has only begun', (word) => {
    expect(at(word)).toBe('returning');
    expect(isCashOutOver(at(word), true)).toBe(false);
  });

  it.each(['cancel_requested', 'cancellation_pending', 'cancelling'])('"%s" has only begun', (word) => {
    expect(at(word)).toBe('cancelling');
    expect(isCashOutOver(at(word), false)).toBe(false);
  });

  it.each(['settlement_pending', 'disbursement_processing', 'not settled', 'failed: requested again', 'processing', 'order.processing', 'partially_refunded', 'not refunded'])('"%s" is no ending', (word) => {
    expect(at(word)).toBe('moving');
    expect(isCashOutOver(at(word), true)).toBe(false);
  });

  it.each(['nonrefundable', 'a new word', 'unsuccessful', ''])('"%s" is not known, so nothing is made of it', (word) => {
    expect(at(word)).toBe('unknown');
    expect(isCashOutOver(at(word), true)).toBe(false);
    expect(isPaidFor(at(word))).toBe(true);
    expect(hasUsdc(at(word))).toBe(false);
  });

  it.each(['failed: account not found', 'refund_failed', 'refund rejected', 'failed: refund timeout', 'declined', 'payout error'])('"%s" failed, and nothing came back', (word) => {
    expect(at(word)).toBe('failed');
    expect(isCashOutOver(at(word), true)).toBe(false);
  });

  it('knows who has to act before the money is there', () => {
    for (const word of ['initiated', 'processing: wallet worker on it..', 'pending', 'awaiting_deposit', 'waiting for deposit', 'payment not received', 'created', 'unpaid']) expect(at(word)).toBe('waiting');
    expect(at('processing: in bank queue')).toBe('bank');
  });

  it('reads the endings, also with a second word behind them', () => {
    expect(at('refunded')).toBe('returned');
    expect(at('refunded (failed)')).toBe('returned');
    expect(at('refund (failed)')).toBe('returned');
    expect(at('refund completed')).toBe('returned');
    expect(at('timed out')).toBe('expired');
    expect(at('expired (timeout)')).toBe('expired');
    expect(at('timeout: payout never completed')).toBe('expired');
    expect(at('cancelled (failed)')).toBe('cancelled');
    expect(at('reversed (failed)')).toBe('cancelled');
    expect(at('failed')).toBe('failed');
    expect(at('rejected')).toBe('failed');
  });

  it('an order that failed with the USDC in it is asked about until they are accounted for', () => {
    for (const word of ['failed', 'cancelled', 'expired']) {
      expect(isCashOutOver(at(word), true)).toBe(false);
      expect(isCashOutOver(at(word), false)).toBe(true);
    }
    expect(isCashOutOver(at('refunded'), true)).toBe(true);
    expect(isCashOutOver(at('settled'), true)).toBe(true);
  });

  it('offers no payment unless the server waits for one', () => {
    expect(isPaidFor(at('initiated'))).toBe(false);
    for (const word of ['processing: in bank queue', 'refund_pending', 'cancel_requested', 'disbursed']) expect(isPaidFor(at(word))).toBe(true);
  });

  it('knows from the word that the USDC came in', () => {
    for (const word of ['processing: in bank queue', 'disbursed', 'settled', 'refund_pending']) expect(hasUsdc(at(word))).toBe(true);
    for (const word of ['initiated', 'cancel_requested', 'failed']) expect(hasUsdc(at(word))).toBe(false);
  });
});
