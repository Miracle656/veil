import { StrKey } from '@stellar/stellar-sdk';

import { isLookupCandidate, lookupName } from '../nameLookup';
import { validateMemo } from '../sep7';

const ACCOUNT = StrKey.encodeContract(Buffer.alloc(32, 7));

describe('lookupName', () => {
  it('reports the account a name points at', async () => {
    const resolve = jest.fn().mockResolvedValue({ account_id: ACCOUNT });

    await expect(lookupName('  jack*useveilapp.xyz ', resolve)).resolves.toEqual({
      status: 'resolved',
      name: 'jack*useveilapp.xyz',
      accountId: ACCOUNT,
    });
    expect(resolve).toHaveBeenCalledWith('jack*useveilapp.xyz');
  });

  it('gives the memo that the server says to use, when it says one', async () => {
    const memoIn = async (answer: object) => {
      const found = await lookupName('ada*bank.example', jest.fn().mockResolvedValue({ account_id: ACCOUNT, ...answer }));
      return found.status === 'resolved' ? found.memo : found;
    };
    expect(await memoIn({ memo_type: 'id', memo: '123456' })).toEqual({ text: '123456', type: 'id' });
    expect(await memoIn({ memo: 'ada-7' })).toEqual({ text: 'ada-7', type: 'text' });
    for (const none of [{}, { memo_type: null, memo: null }, { memo_type: 'text', memo: ' ' }]) {
      expect(await memoIn(none)).toBeUndefined();
    }
    // It should be text. A server that gives a number means the same, as long as all of its digits came.
    expect(await memoIn({ memo_type: 'id', memo: 0 })).toEqual({ text: '0', type: 'id' });
    const long = await memoIn(JSON.parse('{ "memo_type": "id", "memo": 12345678901234567890 }'));
    expect(long).toBeDefined();
    expect(validateMemo((long as { text: string }).text, (long as { type: string }).type)).not.toBeNull();
  });

  it('tells an unregistered name apart from a name server that did not answer', async () => {
    // Different facts, different advice: one means "check the spelling", the
    // other means "try again".
    await expect(
      lookupName('nobody*useveilapp.xyz', jest.fn().mockRejectedValue(new Error('address not found'))),
    ).resolves.toEqual({ status: 'not-found', name: 'nobody*useveilapp.xyz' });

    await expect(
      lookupName('jack*useveilapp.xyz', jest.fn().mockRejectedValue(new Error('federation server unreachable'))),
    ).resolves.toEqual({ status: 'unreachable', name: 'jack*useveilapp.xyz' });
  });

  it('does not look up an address or a half-typed name', async () => {
    const resolve = jest.fn();

    await expect(lookupName(ACCOUNT, resolve)).resolves.toEqual({ status: 'idle' });
    await expect(lookupName('jack*', resolve)).resolves.toEqual({ status: 'idle' });
    await expect(lookupName('', resolve)).resolves.toEqual({ status: 'idle' });
    expect(resolve).not.toHaveBeenCalled();
    expect(isLookupCandidate(ACCOUNT)).toBe(false);
    expect(isLookupCandidate('jack*useveilapp.xyz')).toBe(true);
  });
});
