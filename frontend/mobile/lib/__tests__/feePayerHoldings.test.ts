/** Whether something of the spending account stays with it: then the wallet goes on with that account. */
import { Keypair, StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk';

const mockWallet = StrKey.encodeContract(Buffer.alloc(32, 7));
const mockSpending = Keypair.random().publicKey();
let mockKeyRead = true;
const mockRead = jest.fn();
jest.mock('../contractInvoke', () => ({ simulateRead: (...args: unknown[]) => mockRead(...args) }));
jest.mock('../network', () => ({ getNetwork: () => ({ name: 'mainnet', horizonUrl: 'https://horizon.example' }) }));
jest.mock('../ownAddresses', () => ({ getOwnAddresses: async () => ({ wallet: mockWallet, spending: mockKeyRead ? mockSpending : null }) }));

import { mayHoldCollectibles } from '../feePayerHoldings';
import { loadOwnedNames, rememberOwnName } from '../ownedNames';

/** Where each name leads, and who owns the first Veil-ian. Null: no answer. */
let leads: Record<string, string | null>;
let owner: string | null;
beforeEach(() => {
  [leads, owner, mockKeyRead] = [{}, mockWallet, true];
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ _embedded: { records: [] } }) })) as never;
  mockRead.mockReset().mockImplementation(async (_contract: string, method: string, args: xdr.ScVal[]) => {
    if (method === 'sold') return [1];
    if (method === 'owner_of') return owner;
    const name = scValToNative(args[0]) as string;
    if (method === 'state') return name in leads ? 0 : 2;
    return method === 'resolve' ? leads[name] : null;
  });
});

it('a name that leads to it does, as long as it does', async () => {
  leads = { ada: mockSpending };
  await rememberOwnName('ada');
  expect(await mayHoldCollectibles(mockSpending)).toBe(true);
  leads = {};
  expect(await mayHoldCollectibles(mockSpending)).toBe(false);
});

it('is about the account that was asked about, also when its key cannot be read just now', async () => {
  mockKeyRead = false;
  leads = { ada: mockSpending };
  await rememberOwnName('ada');
  expect(await mayHoldCollectibles(mockSpending)).toBe(true);
  leads = { ada: Keypair.random().publicKey() };
  expect(await mayHoldCollectibles(mockSpending)).toBe(false);
});

it('a name that leads to the wallet does not, and the wallet keeps it among its names', async () => {
  leads = { obi: mockWallet };
  await rememberOwnName('obi');
  expect(await mayHoldCollectibles(mockSpending)).toBe(false);
  expect((await loadOwnedNames({ wallet: mockWallet, spending: mockSpending })).names).toMatchObject([{ name: 'obi', pointsAt: mockWallet }]);
});

it('a Veil-ian does, and so does what could not be read', async () => {
  owner = mockSpending;
  expect(await mayHoldCollectibles(mockSpending)).toBe(true);
  owner = null;
  expect(await mayHoldCollectibles(mockSpending)).toBe(true);
  owner = mockWallet;
  leads = { eze: null };
  await rememberOwnName('eze');
  expect(await mayHoldCollectibles(mockSpending)).toBe(true);
});
