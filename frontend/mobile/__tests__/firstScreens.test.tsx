/** The first screens: welcome, "Your passkey", signing in, and that no wallet is ever replaced. */
import { act, byId, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import AsyncStorage from '@react-native-async-storage/async-storage';

import Welcome from '../app/(onboarding)/welcome';
import CreateWallet from '../app/create-wallet';
import Login from '../app/login';
import RemoveWallet, { CONFIRM_WORD } from '../app/settings/danger';

const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockParams: Record<string, string> = {};
let mockHas = false;
const mockCreate = jest.fn();
const mockKey = jest.fn(async () => ({ address: 'G', funded: true }));
const mockImport = jest.fn(async (_key: string) => ({ address: 'G', funded: true }));
const mockLogin = jest.fn(async () => ({}));
const mockReset = jest.fn(async () => undefined);
const mockWalletOn = jest.fn(async (_network: string) => false);

jest.mock('expo-router', () => {
  const router = { push: (to: string) => mockPush(to), back: jest.fn(), canGoBack: () => true, canDismiss: () => false, dismissAll: jest.fn(), replace: (to: string) => mockReplace(to) };
  return {
    useRouter: () => router,
    usePathname: () => '/',
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
  };
});
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../components/WalletProvider', () => ({ useWallet: () => ({ wallet: {}, clearSession: jest.fn() }) }));
jest.mock('../lib/walletStore', () => ({ hasUsableWallet: async () => mockHas, getWalletAddress: async () => 'CABCDEFGHIJKLMNOP', resetWallet: () => mockReset() }));
jest.mock('../lib/sdkStorage', () => ({ SDK_KEY_ID: 'id', getSdkItem: async () => null }));
jest.mock('../lib/passkeyWallet', () => ({ FEE_PAYER_PRF_SALT: new Uint8Array(1), createPasskeyWallet: (...a: unknown[]) => mockCreate(...a), recreatePasskeyWallet: jest.fn(async () => ({ ok: false, reason: 'funded' })) }));
jest.mock('../lib/testnetWallet', () => ({ createTestnetWallet: () => mockKey(), importTestnetWallet: (key: string) => mockImport(key) }));
jest.mock('../lib/passkeyLogin', () => ({ loginWithPasskey: () => mockLogin(), loginWithAddress: jest.fn() }));
jest.mock('../lib/passkey', () => ({ evaluatePrf: jest.fn(), isExcludedCredentialExists: () => false, isNoCredentialProvider: () => false, NO_CREDENTIAL_PROVIDER_MESSAGE: 'no provider' }));
jest.mock('../lib/whichWallet', () => ({ ...jest.requireActual('../lib/whichWallet'), walletOn: (network: string) => mockWalletOn(network) }));
jest.mock('../lib/settingsFacts', () => ({ waysBack: async () => '1 of 3' }));

const settle = (ms = 5) => act(async () => new Promise((ok) => setTimeout(ok, ms)));
beforeEach(async () => {
  jest.clearAllMocks();
  mockParams = {};
  mockHas = false;
  await AsyncStorage.clear();
});

it('says what Veil is and has two ways on, on a small phone too', () => {
  const tree = draw(<Welcome />, SMALL);
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Yours', 'A wallet that opens with a passkey', 'Make a wallet', 'I already have one']));
  press(tree, 'welcome-create');
  expect(mockPush).toHaveBeenLastCalledWith('/create-wallet');
  press(tree, 'welcome-recover');
  expect(mockPush).toHaveBeenLastCalledWith('/login?ask=1');
});

it('goes straight Home when the wallet is made', async () => {
  mockCreate.mockResolvedValue({ status: 'created', wallet: { address: 'C', funded: true, recoverable: true } });
  const tree = draw(<CreateWallet />);
  await settle();
  press(tree, 'create-passkey-button');
  await settle();
  expect(mockReplace).toHaveBeenCalledWith('/dashboard');
});

it('makes no wallet where there is one, by no button', async () => {
  mockHas = true;
  const tree = draw(<CreateWallet />);
  await settle();
  expect(byId(tree, 'create-wallet-has-one-screen')).toBeDefined();
  expect(byId(tree, 'create-passkey-button')).toBeUndefined();
  expect(byId(tree, 'create-wallet-button')).toBeUndefined();
  press(tree, 'create-wallet-open-mine');
  expect(mockReplace).toHaveBeenCalledWith('/dashboard');
});

it('looks again at the button, for a wallet that came in between', async () => {
  const tree = draw(<CreateWallet />);
  await settle();
  mockHas = true;
  press(tree, 'create-wallet-button');
  await settle();
  expect(mockKey).not.toHaveBeenCalled();
  expect(byId(tree, 'create-wallet-has-one-screen')).toBeDefined();
});

it('keeps nothing until somebody decides, when the way back is missing', async () => {
  const commit = jest.fn(async () => ({ address: 'C', funded: true }));
  mockCreate.mockResolvedValue({ status: 'unsupported', walletAddress: 'C', keyId: 'k', issue: 'unsupported', commit });
  const tree = draw(<CreateWallet />);
  await settle();
  press(tree, 'create-passkey-button');
  await settle();
  expect(wordsOf(tree)).toContain('It would not follow you to a new phone');
  expect(commit).not.toHaveBeenCalled();
  press(tree, 'create-wallet-recreate-precommit');
  await settle();
  // Its spending account is on the ledger: another passkey is not offered again.
  expect(wordsOf(tree)).toContain('Keep this passkey');
  press(tree, 'create-wallet-save-backup-precommit');
  await settle();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledWith('/settings/backup');
});

it('asks for the passkey at once when somebody comes from the first screen, and only once', async () => {
  mockParams = { ask: '1' };
  mockLogin.mockRejectedValueOnce(new Error('Passkey sign-in was cancelled.'));
  const tree = draw(<Login />);
  await settle(400);
  expect(mockLogin).toHaveBeenCalledTimes(1);
  await settle(400);
  expect(mockLogin).toHaveBeenCalledTimes(1);
  press(tree, 'login-passkey-button');
  await settle();
  expect(mockReplace).toHaveBeenCalledWith('/dashboard');
});

it('says nothing when the question about the passkey was closed, and says why when it failed', async () => {
  mockLogin.mockRejectedValueOnce({ error: 'UserCancelled' });
  const tree = draw(<Login />);
  press(tree, 'login-passkey-button');
  await settle();
  const shown = () => tree.root.findAll((n) => n.props.testID === 'login-error').length;
  expect(shown()).toBe(0);
  mockLogin.mockRejectedValueOnce(new Error('No wallet was found.'));
  press(tree, 'login-passkey-button');
  await settle();
  expect(shown()).toBeGreaterThan(0);
});

it('brings in no bare key over a wallet that is here', async () => {
  mockHas = true;
  const tree = draw(<Login />);
  press(tree, 'login-secret-toggle');
  const field = tree.root.findAll((n) => n.props.testID === 'login-secret-input' && typeof n.props.onChange === 'function')[0];
  act(() => field.props.onChange('S'.repeat(56)));
  press(tree, 'login-secret-submit');
  await settle();
  expect(mockImport).not.toHaveBeenCalled();
  expect(wordsOf(tree).join(' ')).toContain('There is a wallet on this phone already');
});

it('removes a wallet only after the word and the tick', async () => {
  const tree = draw(<RemoveWallet />);
  await settle();
  press(tree, 'danger-remove');
  expect(mockReset).not.toHaveBeenCalled();
  const field = tree.root.findAll((n) => n.props.testID === 'danger-word' && typeof n.props.onChange === 'function')[0];
  act(() => field.props.onChange(CONFIRM_WORD.toLowerCase()));
  press(tree, 'danger-remove');
  expect(mockReset).not.toHaveBeenCalled();
  press(tree, 'danger-understood');
  press(tree, 'danger-remove');
  await settle();
  expect(mockReset).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith('/welcome');
});

it('says that the other wallet stays only when there is one', async () => {
  const without = draw(<RemoveWallet />);
  await settle();
  expect(wordsOf(without)).not.toContain('Stays');
  mockWalletOn.mockResolvedValueOnce(true);
  const withOne = draw(<RemoveWallet />);
  await settle();
  expect(mockWalletOn).toHaveBeenLastCalledWith('mainnet');
  expect(wordsOf(withOne)).toContain('The other wallet, for real money');
});
