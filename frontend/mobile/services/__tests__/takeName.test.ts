import { UnconfirmedTransactionError } from '../../shared/lib/txUnconfirmed';

const HASH = 'a'.repeat(64);
const mockAccount = 'GSPENDING';
jest.mock('../read', () => ({ ready: async () => ({ name: 'mainnet' }), spendingAccount: async () => mockAccount }));
const mockRegister = jest.fn();
jest.mock('../../lib/names', () => ({ registerName: (...args: unknown[]) => mockRegister(...args) }));
const mockOutcome = jest.fn();
jest.mock('../unconfirmed', () => ({ ...jest.requireActual('../unconfirmed'), tradeOutcome: (...args: unknown[]) => mockOutcome(...args) }));

import { deviceStore } from '../../shared/lib/deviceStore';
import { settleOrder } from '../orderPay';
import { NAME_IN_DOUBT, takeName } from '../takeName';

type Sending = (sent: { hash: string; until: number }) => void;
const sent = (end: () => unknown) => async (_wallet: string, _name: string, _years: number, onSending: Sending) => {
  onSending({ hash: HASH, until: 9_999_999_999 });
  return end();
};
beforeEach(() => {
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  mockRegister.mockReset();
  mockOutcome.mockReset().mockResolvedValue(null);
});

it('takes no other name while nobody knows what became of the last one', async () => {
  mockRegister.mockImplementation(sent(() => { throw new UnconfirmedTransactionError('no answer', HASH, 9_999_999_999); }));
  expect(await takeName('CWALLET', 'ada', 1)).toEqual({ is: 'not-yet', hash: HASH });
  await expect(takeName('CWALLET', 'ada', 1)).rejects.toThrow(NAME_IN_DOUBT);
  await expect(takeName('CWALLET', 'obi', 1)).rejects.toThrow(NAME_IN_DOUBT);
  expect(mockRegister).toHaveBeenCalledTimes(1);
  mockOutcome.mockResolvedValue('went-through');
  expect(await settleOrder('name')).toMatchObject({ is: 'went-through', orderId: 'ada' });
});

it('keeps nothing of one that went through, was refused, or was never sent', async () => {
  mockRegister.mockImplementation(sent(() => HASH));
  expect(await takeName('CWALLET', 'ada', 2)).toEqual({ is: 'went-through', hash: HASH });
  expect(await settleOrder('name')).toEqual({ is: 'nothing' });
  mockRegister.mockImplementation(sent(() => { throw new Error('refused'); }));
  await expect(takeName('CWALLET', 'ada', 2)).rejects.toThrow('refused');
  expect(await settleOrder('name')).toEqual({ is: 'nothing' });
  mockRegister.mockRejectedValue(new Error('cancelled'));
  await expect(takeName('CWALLET', 'ada', 2)).rejects.toThrow('cancelled');
  expect(await settleOrder('name')).toEqual({ is: 'nothing' });
});
