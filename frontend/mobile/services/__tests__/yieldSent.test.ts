const mockOutcome = jest.fn();
jest.mock('../../shared/lib/yield/move', () => ({ sentOutcome: (...args: unknown[]) => mockOutcome(...args) }));
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => null }));

import { hydrateNetwork } from '../../lib/network';
import { deviceStore } from '../../shared/lib/deviceStore';
import { keepIfUnknown, sentFromYield, settleSent } from '../yieldSent';

const ticket = { network: 'testnet' as const, account: 'GABC' };
const HASH = 'ef'.repeat(32);
const unknown = { is: 'unknown' as const, network: 'testnet' as const, hash: HASH, link: 'https://x', until: 1_900_000_000, message: '' };

beforeAll(() => hydrateNetwork());
beforeEach(() => {
  mockOutcome.mockReset();
  for (const key of deviceStore.keys()) deviceStore.remove(key);
});

it('keeps only what is not known, for that account and network', () => {
  expect(keepIfUnknown(ticket, 'Putting it in', { is: 'refused' })).toBeNull();
  expect(sentFromYield(ticket)).toBeNull();
  keepIfUnknown(ticket, 'Putting 4.00 USDC into TestnetV2', unknown);
  expect(sentFromYield(ticket)).toEqual({ hash: HASH, link: 'https://x', until: 1_900_000_000, what: 'Putting 4.00 USDC into TestnetV2' });
  expect(sentFromYield({ ...ticket, network: 'mainnet' })).toBeNull();
  expect(sentFromYield({ ...ticket, account: 'GXYZ' })).toBeNull();
});

it('lets go of it only once the network has said what became of it', async () => {
  const sent = keepIfUnknown(ticket, 'x', unknown)!;
  mockOutcome.mockResolvedValueOnce('not-yet').mockResolvedValueOnce('unknown').mockResolvedValueOnce('went-through');
  expect(await settleSent(ticket, sent)).toBe('not-yet');
  expect(await settleSent(ticket, sent)).toBe('cannot-say');
  expect(sentFromYield(ticket)).not.toBeNull();
  expect(await settleSent(ticket, sent)).toBe('went-through');
  expect(sentFromYield(ticket)).toBeNull();
});
