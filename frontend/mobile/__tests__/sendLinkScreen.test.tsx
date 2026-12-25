/** Money by link: what it costs and what it means is said before it is made, and the link is shown once. */
import { act, byId, draw, press, wordsOf } from '../components/kit/testing';

import { Keypair } from '@stellar/stellar-sdk';

const mockMe = Keypair.random().publicKey();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => ({ back: jest.fn(), canGoBack: () => true, push: jest.fn() }), useFocusEffect: (f: () => void) => useEffect(f, [f]), useLocalSearchParams: () => ({ mode: 'link', amount: '10' }) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('expo-camera', () => ({ CameraView: 'CameraView', useCameraPermissions: () => [null, jest.fn()] }));
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('react-native-keyboard-controller', () => ({ useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../components/WalletProvider', () => ({ useWallet: () => ({ wallet: { deploy: jest.fn() } }) }));
jest.mock('../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children('testnet') }));
const mockRead = jest.fn();
jest.mock('../services/send', () => ({ ...jest.requireActual('../services/send'), readSend: () => mockRead() }));
const mockMake = jest.fn();
const mockWaiting = jest.fn();
const mockShown = jest.fn(async (..._a: unknown[]) => undefined);
beforeEach(() => mockWaiting.mockReset().mockResolvedValue({ is: 'nothing' }));
jest.mock('../services/moneyLink', () => ({ ...jest.requireActual('../services/moneyLink'), makeLink: (...a: unknown[]) => mockMake(...a), waitingLink: () => mockWaiting(), linkWasShown: (...a: unknown[]) => mockShown(...a) }));

import SendRoute from '../app/send';

const units = (n: number) => BigInt(Math.round(n * 1e7));
const coin = (spending: number, wallet: number) => ({ code: 'XLM', issuer: null, name: 'Stellar Lumens', account: units(spending + 1), spending: units(spending), wallet: units(wallet), usd: null });
const now = (spending: number, wallet = 0) => ({ network: 'testnet', account: mockMe, wallet: null, walletShut: null, walletRead: true, fee: 100n, callRoom: units(0.05), coins: [coin(spending, wallet)] });
const drawn: ReturnType<typeof draw>[] = [];
const open = async () => {
  const tree = draw(<SendRoute />);
  drawn.push(tree);
  await settle();
  return tree;
};
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
};
afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));

it('says what it costs, who can take it and what can be lost, before it is made; then shows the link once', async () => {
  mockRead.mockResolvedValue(now(50));
  mockMake.mockImplementation(async (_order, told) => {
    const ended = { is: 'sent', hash: 'ab', link: null, network: 'testnet', value: { claimUrl: 'https://app.useveilapp.xyz/claim/x#s=y', amount: '10', assetCode: 'XLM' } };
    told(ended);
    return ended;
  });
  const tree = await open();
  // 1 XLM waits with the link, so it cannot be sent as well.
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['49 XLM available', 'Check it']));
  press(tree, 'send-link-next');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['1 XLM, comes back', 'Anyone with this link can claim it.', 'You can take it back after 7 days']));
  expect(byId(tree, 'send-link-key')).toBeDefined();
  press(tree, 'send-submit');
  await settle();
  expect(mockMake.mock.calls[0][0]).toMatchObject({ amount: units(10), seconds: 604_800, account: mockMe });
  expect(byId(tree, 'send-link-qr')).toBeDefined();
  expect(byId(tree, 'send-link-once')).toBeDefined();
});

it('money that is in the wallet is moved first', async () => {
  mockRead.mockResolvedValue(now(5, 40));
  const tree = await open();
  expect(wordsOf(tree)).toContain('Move it first');
});

it('one whose answer got lost is not made twice: the page asks, and shows the link when it went through', async () => {
  mockRead.mockResolvedValue(now(50));
  mockMake.mockReset().mockImplementation(async (_order, told) => {
    const ended = { is: 'unknown', hash: 'ab', link: null, network: 'testnet', until: 1, message: 'It may still have gone through.' };
    mockWaiting.mockResolvedValue({ is: 'made', made: { claimUrl: 'https://app.useveilapp.xyz/claim/x#s=y', amount: '10', assetCode: 'XLM' } });
    told(ended);
    return ended;
  });
  const tree = await open();
  press(tree, 'send-link-next');
  press(tree, 'send-submit');
  await settle();
  expect(mockMake).toHaveBeenCalledTimes(1);
  expect(byId(tree, 'send-link-qr')).toBeDefined();
});

it('one that was never shared is shown first when the page opens again', async () => {
  mockRead.mockResolvedValue(now(50));
  mockWaiting.mockResolvedValue({ is: 'made', made: { claimUrl: 'https://app.useveilapp.xyz/claim/x#s=y', amount: '7', assetCode: 'XLM' } });
  const tree = await open();
  expect(byId(tree, 'send-link-qr')).toBeDefined();
});

it('one whose time is over is not offered to be shared: the page says where its money is, and another can be made', async () => {
  mockRead.mockResolvedValue(now(50));
  mockWaiting.mockResolvedValue({ is: 'over', made: { claimUrl: 'https://app.useveilapp.xyz/claim/x#s=y', amount: '7', assetCode: 'XLM' } });
  const tree = await open();
  expect(byId(tree, 'send-link-qr')).toBeUndefined();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Your link for 7 XLM was never shared, and its time is over. Take the money back under Links you made.', 'Check it']));
});
