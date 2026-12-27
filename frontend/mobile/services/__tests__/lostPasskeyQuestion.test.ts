/**
 * Somebody presses Home while the phone asks for the passkey, and comes back by Veil's icon:
 * Android closes the sheet and says nothing. Whatever asked then ends, says that there was no
 * answer, and the next payment can go.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { AppState, type AppStateStatus } from 'react-native';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(n).fill(7) }));
/** The phone's sheets that are open now, each waiting for its answer. */
const mockOpen: ((answer: unknown) => void)[] = [];
const mockSheet = () => new Promise((answer) => mockOpen.push(answer));
jest.mock('react-native-passkeys', () => ({ isSupported: () => true, get: () => mockSheet(), create: () => mockSheet() }));

import { clearNetworkOverride, getNetworkName, hydrateNetwork, setNetwork } from '../../lib/network';
import { checkOldAddress } from '../../lib/oldAddressCheck';
import { assertForKeyRecovery, assertWithPrf, createSignerPasskey, discoverWithPrf, evaluatePrf, signPayloadWithPasskey } from '../../lib/passkey';
import { createRecoverySigner } from '../../lib/recovery';
import { setPasskeyCredential } from '../../lib/walletStore';
import { requirePasskey } from '../../shared/lib/passkeyAuth';
import { act, type Doing } from '../act';

const HASH = 'cd'.repeat(32);
const key = Keypair.random();
const heard = new Set<(state: AppStateStatus) => void>();
const phone = (state: AppStateStatus) => [...heard].forEach((hear) => hear(state));

/** Until the sheet is up. */
const asked = async () => {
  for (let i = 0; i < 50 && !mockOpen.length; i++) await jest.advanceTimersByTimeAsync(10);
  expect(mockOpen).toHaveLength(1);
};
const homeAndIcon = async () => {
  await asked();
  phone('background');
  await jest.advanceTimersByTimeAsync(30_000);
  phone('active');
  await jest.advanceTimersByTimeAsync(5_100);
};

beforeEach(async () => {
  mockOpen.length = 0;
  heard.clear();
  mockSecure.clear();
  mockSecure.set('veil_signer_secret', key.secret());
  mockSecure.set('veil_signer_secret_mainnet', key.secret());
  await hydrateNetwork();
  await clearNetworkOverride();
  await setPasskeyCredential('AAAA', '04'.repeat(65));
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, hear) => {
    heard.add(hear);
    return { remove: () => void heard.delete(hear) } as ReturnType<typeof AppState.addEventListener>;
  });
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const NO_ANSWER = 'The question about your passkey got no answer. Try again.';

it('ends the payment with nothing sent, says so, and lets the next one and a change of network through', async () => {
  const sent: string[] = [];
  const pay = (name: string, seen: string[]) =>
    act({ network: 'testnet', account: key.publicKey() }, (doing: Doing<unknown>) => void seen.push(doing.is), async () => {
      await requirePasskey();
      sent.push(name);
      return { hash: HASH, value: undefined };
    });
  const seen: string[] = [];
  const first = pay('first', seen);
  await homeAndIcon();
  expect(seen).toEqual(['checking', 'passkey', 'refused']);
  expect(await first).toEqual({ is: 'refused', message: NO_ANSWER });

  // The first sheet's answer comes after all. It is not taken for the second payment, nor for the first.
  const late = mockOpen.splice(0)[0];
  const again: string[] = [];
  const second = pay('second', again);
  await asked();
  late({ id: 'AAAA' });
  await jest.advanceTimersByTimeAsync(100);
  expect(sent).toEqual([]);
  mockOpen[0]({ id: 'AAAA' });
  await jest.advanceTimersByTimeAsync(100);
  expect(await second).toMatchObject({ is: 'sent', hash: HASH });
  expect(sent).toEqual(['second']);

  await setNetwork('mainnet');
  expect(getNetworkName()).toBe('mainnet');
});

it.each<[string, () => Promise<unknown>, unknown]>([
  ['signing for the wallet', () => signPayloadWithPasskey(new Uint8Array(32)), NO_ANSWER],
  ['the quantum signature', () => assertWithPrf('AAAA', new Uint8Array(32), { first: new Uint8Array(32) }), NO_ANSWER],
  ['signing in', () => discoverWithPrf(new Uint8Array(32)), NO_ANSWER],
  ['the second question of a new wallet', () => evaluatePrf('AAAA', new Uint8Array(32)), { output: null, outcome: 'cancelled' }],
  ['a second passkey', () => createSignerPasskey([]), NO_ANSWER],
  ['finding the wallet’s key', () => assertForKeyRecovery('AAAA'), null],
  ['the passkey of a recovery', () => createRecoverySigner(), null],
  ['looking for an old address', () => checkOldAddress(Keypair.random().publicKey()), 'The question about the passkey got no answer.'],
])('gives up %s', async (_, ask, wanted) => {
  let end: unknown = 'open';
  void ask().then((value) => (end = value), (error: Error) => (end = error.message));
  await homeAndIcon();
  expect(end).toEqual(wanted);
});
