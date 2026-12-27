/** Settings: eleven quiet rows, what stands at their end, and the change between test and real money. */
import { act, byId, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import SettingsScreen, { notified } from '../app/settings/index';
import AboutScreen from '../app/settings/about';
import { DEFAULT_LOCK_TIMEOUT } from '../lib/appLock';

const mockPush = jest.fn();
const mockAsk = jest.fn(async () => undefined);
const mockSetNetwork = jest.fn(async (_name: string) => undefined);
let mockNetwork = 'testnet';
let mockHasWallet = true;
let mockPasskeys: string | null = '2';

jest.mock('expo-router', () => {
  const router = { push: (to: string) => mockPush(to), back: jest.fn(), canGoBack: () => true, replace: jest.fn() };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]) };
});
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../hooks/useOriginPermissions', () => ({ useOriginPermissions: () => ({ grants: [], isHydrated: true }) }));
jest.mock('../lib/network', () => ({ ...jest.requireActual('../lib/network'), setNetwork: (name: string) => mockSetNetwork(name) }));
jest.mock('../lib/settingsFacts', () => ({ passkeyCount: async () => mockPasskeys, waysBack: async () => '1 of 3' }));
const mockThere = jest.fn(async () => 'here');
jest.mock('../lib/whichWallet', () => ({ ...jest.requireActual('../lib/whichWallet'), walletOn: async () => mockHasWallet, toTheWalletThereIs: () => mockThere() }));
let mockLets: boolean | null = true;
jest.mock('../lib/notifications', () => ({ phoneLetsNotify: async () => mockLets }));
jest.mock('../lib/appUpdate', () => ({ checkForUpdate: async () => ({ state: 'current' }) }));
jest.mock('../lib/onramp', () => ({ isNairaVerified: async () => false, isNairaKycMismatch: async () => false }));
jest.mock('../lib/whatsNew', () => ({ ...jest.requireActual('../lib/whatsNew'), askForWhatsNew: () => mockAsk() }));

const settle = () => act(async () => new Promise((ok) => setTimeout(ok, 5)));
const drawn: ReturnType<typeof draw>[] = [];
const show = async (phone?: typeof SMALL) => {
  const tree = draw(<SettingsScreen />, phone);
  drawn.push(tree);
  await settle();
  return tree;
};

beforeEach(() => {
  mockNetwork = 'testnet';
  mockHasWallet = true;
  mockPasskeys = '2';
  mockLets = true;
  mockPush.mockClear();
  mockSetNetwork.mockClear();
});
// What is said in passing goes away after 2.6 seconds, when this file is long over.
afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));

const ROWS = ['Passkeys', 'Ways back in', 'Lock', 'Apps with permission', 'Address book', 'What’s new', 'Look', 'Money shown in', 'Notifications', 'Help and about', 'Remove this wallet'];

it.each([['a large phone', undefined], ['a small one', SMALL]] as const)('has eleven rows on %s, each with what holds now', async (_name, phone) => {
  const words = wordsOf(await show(phone as typeof SMALL | undefined));
  expect(words.filter((word) => ROWS.includes(word))).toEqual(ROWS);
  for (const now of ['Test money has no value.', '2', '1 of 3', `After ${DEFAULT_LOCK_TIMEOUT} minutes`, 'None', 'Empty', '5 cards', 'US dollars', 'Money and news']) expect(words).toContain(now);
});

it('says so when the phone itself refuses notifications, and nothing when that cannot be read', async () => {
  mockLets = false;
  expect(wordsOf(await show())).toContain('Off in your phone');
  mockLets = null;
  expect(wordsOf(await show())).toContain('Money and news');
});

it('says nothing about passkeys it could not read', async () => {
  mockPasskeys = null;
  const words = wordsOf(await show());
  expect(words[words.indexOf('Passkeys') + 1]).toBe('Ways back in');
});

it('asks before it uses real money, and stays when nobody says yes', async () => {
  const tree = await show();
  press(tree, 'settings-network-Real');
  expect(wordsOf(tree)).toContain('Use real money?');
  expect(mockSetNetwork).not.toHaveBeenCalled();
  press(tree, 'settings-real-yes');
  await settle();
  expect(mockSetNetwork).toHaveBeenCalledWith('mainnet');
});

it('stays with the money there is a wallet for, until somebody goes to make the other one', async () => {
  mockHasWallet = false;
  const tree = await show();
  press(tree, 'settings-network-Real');
  press(tree, 'settings-real-yes');
  await settle();
  expect(wordsOf(tree)).toContain('No wallet for real money yet');
  // Nothing has changed under them, so closing this leaves everything as it was.
  expect(mockSetNetwork).not.toHaveBeenCalled();
  press(tree, 'settings-make-wallet');
  await settle();
  expect(mockSetNetwork).toHaveBeenCalledWith('mainnet');
  expect(mockPush).toHaveBeenCalledWith('/create-wallet');
});

it('looks, whenever somebody comes here, that the money that is chosen has a wallet', async () => {
  mockThere.mockClear();
  await show();
  expect(mockThere).toHaveBeenCalledTimes(1);
});

it('shows What’s new again when it is asked for', async () => {
  press(await show(), 'settings-news');
  expect(mockAsk).toHaveBeenCalledTimes(1);
});

it('says what notifications are on', () => {
  expect(notified({ activity: true, product: false })).toBe('Money');
  expect(notified({ activity: false, product: false })).toBe('Safety only');
});

it('leads to the pages of Settings, from its first page and from Help and about', async () => {
  const main = await show();
  const about = draw(<AboutScreen />);
  drawn.push(about);
  await settle();
  for (const [id, to] of [
    ['about-profile', '/settings/profile'],
    ['about-name', '/names'],
    ['about-veilians', '/veil-ians'],
    ['about-discord', '/link-discord'],
    ['about-coins', '/assets'],
    ['about-voice', '/settings/voice'],
    ['about-privacy', '/settings/privacy'],
    ['about-network', '/settings/network'],
  ]) {
    press(about, id);
    expect(mockPush).toHaveBeenLastCalledWith(to);
  }
  for (const [id, to] of [
    ['settings-passkeys', '/settings/passkeys'],
    ['settings-recovery', '/settings/recovery'],
    ['settings-lock', '/settings/security'],
    ['settings-permissions', '/settings/permissions'],
    ['settings-contacts', '/contacts'],
    ['settings-notifications', '/settings/notifications'],
    ['settings-about', '/settings/about'],
    ['settings-remove', '/settings/danger'],
  ]) {
    press(main, id);
    expect(mockPush).toHaveBeenLastCalledWith(to);
  }
  expect(byId(about, 'about-identity')).toBeUndefined();
});
