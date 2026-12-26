/** Every passkey the app makes has a label and a number of its own. */
import { createHash } from 'crypto';

import { createSignerPasskey } from '../passkey';
import { createPasskeyWallet } from '../passkeyWallet';
import { createRecoverySigner } from '../recovery';

const mockCreate = jest.fn();
jest.mock('react-native-passkeys', () => ({ isSupported: () => true, create: (...a: unknown[]) => mockCreate(...a), get: jest.fn() }));
let mockTurn = 0;
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(n).fill((mockTurn += 1)) }));
jest.mock('../walletConnect', () => ({ registerAuthEntrySigner: jest.fn(), WALLETCONNECT_SESSIONS_KEY: 'x' }));

const point = Buffer.concat([Buffer.from([4]), createHash('sha512').update('a key').digest()]);
const spki = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), point]).toString('base64url');

beforeEach(() => {
  mockCreate.mockReset().mockResolvedValue({ id: 'cred', response: { getPublicKey: () => spki, transports: [] } });
});

const LABEL = /^Veil \d{1,2} [A-Z][a-z]{2} \d{4} \([0-9a-f]{4}\)$/;

it.each([
  ['one that is added to a wallet', () => createSignerPasskey([])],
  ['one that a wallet comes back with', () => createRecoverySigner()],
])('%s: its day and a tag of its own number, twice another', async (_what, make) => {
  await make();
  await make();
  const [one, two] = mockCreate.mock.calls.map(([asked]) => asked.user as { id: string; name: string; displayName: string });
  for (const user of [one, two]) {
    expect(user.name).toMatch(LABEL);
    expect(user.displayName).toBe(user.name);
    expect(user.name).toContain(`(${Buffer.from(user.id, 'base64url').toString('hex').slice(0, 4)})`);
    expect(Buffer.from(user.id, 'base64url')).toHaveLength(16);
  }
  expect(two.id).not.toBe(one.id);
  expect(two.name).not.toBe(one.name);
});

it('one that a wallet comes back with belongs to Veil’s own domain', async () => {
  await createRecoverySigner();
  expect(mockCreate.mock.calls[0][0].rp.id).toBe('app.useveilapp.xyz');
});

it('one that a new wallet is made with: the SDK gives it its label', async () => {
  const register = jest.fn(async () => {
    throw new Error('stop here');
  });
  await expect(createPasskeyWallet({ register })).rejects.toThrow('stop here');
  expect(register).toHaveBeenCalledWith();
});
