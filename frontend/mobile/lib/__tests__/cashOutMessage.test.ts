import { createCashOutMessage } from '../agentMessages';

describe('cash-out agent reply', () => {
  it('turns a cashOutIntent reply into a cashout hand-off message', () => {
    const intent = { amountNGN: 5_000, rate: 1_500 };
    const message = createCashOutMessage('Your cash-out is ready.', intent);

    expect(message.kind).toBe('cashout');
    expect(message.text).toBe('Your cash-out is ready.');
    expect(message.intent).toEqual(intent);
    expect(message.id).toMatch(/^cashout-/);
  });
});
