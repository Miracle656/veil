/** The phone's secure store does not answer for a second. That is not "nothing there": who decides by it says so, and changes nothing. */
const mockStore = new Map<string, string>();
/** How many more readings of the spending key fail. */
let mockFails = 0;
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => {
    if (key.startsWith('veil_signer_secret') && mockFails > 0) {
      mockFails -= 1;
      throw new Error('keystore');
    }
    return mockStore.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => void mockStore.set(key, value),
  deleteItemAsync: async (key: string) => void mockStore.delete(key),
}));
const mockDiscover = jest.fn();
jest.mock('../passkey', () => ({
  evaluatePrf: async () => ({ outcome: 'ok', output: new Uint8Array(32).fill(7) }),
  discoverWithPrf: () => mockDiscover(),
  nativePrfEvaluator: () => async () => new Uint8Array(32).fill(7),
  requirePasskey: async () => {},
  assertWithPrf: jest.fn(),
}));
const mockMigrate = jest.fn();
jest.mock('../feePayerSweep', () => ({ defaultSweepDeps: () => ({}), migrateFeePayerToPasskey: () => mockMigrate(), sweepStrandedFeePayer: async () => ({ swept: false, reason: 'no-legacy-candidate' }) }));
jest.mock('../feePayerHoldings', () => ({ mayHoldCollectibles: async () => false }));
const mockStays = jest.fn();
jest.mock('../../services/staysBehind', () => ({ whatStaysBehind: () => mockStays() }));
jest.mock('../walletBreadcrumbs', () => ({ readBreadcrumbs: async () => null, writeBreadcrumbs: async () => undefined }));

import { Horizon, Keypair, StrKey } from '@stellar/stellar-sdk';

import { spendingAccount, whereImPaid } from '../../services/read';
import { hydrateNetwork } from '../network';
import { loginWithPasskey } from '../passkeyLogin';
import { recreatePasskeyWallet, retryRecoveryBinding } from '../passkeyWallet';
import { getRetiredFeePayerSecrets, getSignerSecret, readSignerSecret } from '../walletStore';

const old = Keypair.random();
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7));

beforeAll(() => hydrateNetwork());
beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockResolvedValue({} as never);
  mockStore.clear();
  mockStore.set('veil_signer_secret', old.secret());
  mockStore.set('invisible_wallet_address', WALLET);
  mockStore.set('invisible_wallet_key_id', 'AAAA');
  mockFails = 0;
  mockMigrate.mockReset().mockResolvedValue({ swept: true });
  mockStays.mockReset().mockResolvedValue('lent-out');
  mockDiscover.mockReset();
});
afterEach(() => jest.restoreAllMocks());

/** Fails as long as one reading tries. */
const fails = () => (mockFails = 3);

it('the spending account is secured only after a look at what it holds', async () => {
  expect(await retryRecoveryBinding()).toEqual({ bound: false, issue: 'lent-out' });
  fails();
  await expect(retryRecoveryBinding()).rejects.toThrow('safe store');
  expect(mockMigrate).not.toHaveBeenCalled();
  expect(await getSignerSecret()).toBe(old.secret());
  expect(await getRetiredFeePayerSecrets()).toEqual([]);
});

it('and not when this phone has no key for it', async () => {
  mockStore.delete('veil_signer_secret');
  await expect(retryRecoveryBinding()).rejects.toThrow('no key for the spending account');
  expect(await getSignerSecret()).toBeNull();
});

it('no other wallet is made in its place', async () => {
  const register = jest.fn();
  fails();
  await expect(recreatePasskeyWallet({ register })).rejects.toThrow('safe store');
  expect(register).not.toHaveBeenCalled();
});

it('signing in opens the wallet that is here, or says that it could not look', async () => {
  fails();
  await expect(loginWithPasskey()).rejects.toThrow('safe store');
  expect(mockDiscover).not.toHaveBeenCalled();
  expect(await loginWithPasskey()).toMatchObject({ address: WALLET, source: 'local' });
  expect(await getSignerSecret()).toBe(old.secret());
});

it('says what does help once it has gone on for a minute, and no longer once it answers', async () => {
  const start = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(start);
  const says = () => readSignerSecret().then(() => 'read', (e: Error) => e.message);
  mockFails = 15;
  for (let i = 0; i < 3; i++) expect(await says()).toContain('Try again in a moment');
  clock.mockReturnValue(start + 61_000);
  expect(await says()).toMatch(/Restart the phone first.*sign in with your passkey again.*lost with it/);
  expect(await says()).toContain('Restart the phone');
  expect(await says()).toBe('read');
  fails();
  expect(await says()).toContain('Try again in a moment');
});

it('where one is paid is the spending account, or it is said that it could not be read', async () => {
  // As long as both readings try.
  mockFails = 6;
  await expect(whereImPaid()).rejects.toThrow('safe store');
  fails();
  expect(await whereImPaid()).toEqual({ is: 'spending', address: old.publicKey() });
  mockFails = 6;
  await expect(spendingAccount()).rejects.toThrow('safe store');
  mockStore.delete('veil_signer_secret');
  expect(await whereImPaid()).toEqual({ is: 'wallet', address: WALLET });
});
