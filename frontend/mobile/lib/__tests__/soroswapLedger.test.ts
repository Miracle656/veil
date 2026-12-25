import { Address, nativeToScVal, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';

import { KEYS_AT_ONCE, pairsByNumber, sharesIn } from '../soroswapLedger';

const mockGet = jest.fn();
jest.mock('@stellar/stellar-sdk', () => {
  const real = jest.requireActual('@stellar/stellar-sdk');
  return { ...real, rpc: { ...real.rpc, Server: class { getLedgerEntries = (...keys: unknown[]) => mockGet(...keys); } } };
});

const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const FACTORY = contract(1);
const ME = contract(200);
/** A ledger: "contract|name|of" to what is kept there. */
let kept: Record<string, xdr.ScVal>;
beforeEach(() => {
  kept = {};
  mockGet.mockReset().mockImplementation(async (...keys: xdr.LedgerKey[]) => ({
    entries: keys.flatMap((key) => {
      const data = key.contractData();
      const [name, of] = scValToNative(data.key()) as [string, unknown];
      const val = kept[`${Address.fromScAddress(data.contract()).toString()}|${name}|${String(of)}`];
      return val ? [{ key, val: { contractData: () => ({ val: () => val }) } }] : [];
    }),
  }));
});
const amount = (n: bigint) => nativeToScVal(n, { type: 'i128' });

it('finds pairs by their number, two hundred with one request, and leaves out what is not there', async () => {
  kept = { [`${FACTORY}|PairAddressesNIndexed|0`]: new Address(contract(3)).toScVal(), [`${FACTORY}|PairAddressesNIndexed|300`]: new Address(contract(4)).toScVal() };
  const pairs = await pairsByNumber(FACTORY, Array.from({ length: 450 }, (_, i) => i));
  expect([...pairs]).toEqual([[0, contract(3)], [300, contract(4)]]);
  expect(mockGet.mock.calls.map((keys) => keys.length)).toEqual([KEYS_AT_ONCE, KEYS_AT_ONCE, 50]);
});

it('adds up what all owners hold, and nothing is nothing', async () => {
  const [a, b, other] = [contract(5), contract(6), contract(7)];
  kept = { [`${a}|Balance|${a}`]: amount(1000n), [`${a}|Balance|${ME}`]: amount(7n), [`${a}|Balance|${other}`]: amount(5n) };
  expect(await sharesIn([a, b], [ME, other])).toEqual([12n, 0n]);
});

it('does not say "nothing" when shares are kept in another way than it knows', async () => {
  expect(await sharesIn([contract(5)], [ME])).toBeNull();
});

it('asks once more when a request is dropped, and then says so', async () => {
  mockGet.mockRejectedValueOnce(new Error('dropped'));
  expect((await pairsByNumber(FACTORY, [1])).size).toBe(0);
  mockGet.mockRejectedValue(new Error('gone'));
  await expect(pairsByNumber(FACTORY, [1])).rejects.toThrow('gone');
});
