/** Send, as a person meets it: the amount, whom, the check, and each end of a payment. */
import { act, byId, COMMON, draw, press, SMALL, textSize, wordsOf } from '../components/kit/testing';

import { Keypair, MuxedAccount, Account, StrKey } from '@stellar/stellar-sdk';

const mockMe = Keypair.random().publicKey();
const mockAda = Keypair.random().publicKey();
const mockNumbered = new MuxedAccount(new Account(mockAda, '0'), '42').accountId();
const mockWallet = StrKey.encodeContract(Buffer.alloc(32, 9));

let mockParams: Record<string, string> = {};
const mockRouter = { back: jest.fn(), canGoBack: () => true, replace: jest.fn(), push: jest.fn() };
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => mockRouter, useFocusEffect: (f: () => void) => useEffect(f, [f]), useLocalSearchParams: () => mockParams };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('expo-camera', () => ({ CameraView: 'CameraView', useCameraPermissions: () => [null, jest.fn()] }));
jest.mock('expo-file-system/legacy', () => ({ readAsStringAsync: async () => 'AAAA', deleteAsync: async () => undefined, EncodingType: { Base64: 'base64' } }));
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../hooks/useCurrency', () => ({ useCurrency: () => ({ format: (usd: number) => `$${usd.toFixed(2)}` }) }));
jest.mock('../hooks/useHiddenAmounts', () => ({ useHiddenAmounts: () => ({ mask: (s: string) => s }) }));
let mockContacts: { id: string; name: string; address: string }[] = [];
jest.mock('../hooks/useContacts', () => ({ useContacts: () => ({ contacts: mockContacts }) }));
jest.mock('../components/WalletProvider', () => ({ useWallet: () => ({ wallet: { deploy: jest.fn() } }) }));
jest.mock('../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children('testnet') }));
const mockRead = jest.fn();
const mockQuote = jest.fn();
const mockSend = jest.fn();
const mockSettle = jest.fn();
jest.mock('../services/send', () => ({
  ...jest.requireActual('../services/send'),
  readSend: () => mockRead(),
  quoteSend: (...a: unknown[]) => mockQuote(...a),
  send: (...a: unknown[]) => mockSend(...a),
  settleSend: (...a: unknown[]) => mockSettle(...a),
}));
jest.mock('../services/deposits', () => ({ ...jest.requireActual('../services/deposits'), readAlreadyPaid: jest.fn(async () => mockAlready) }));
let mockAlready: unknown = null;

import SendRoute from '../app/send';
import { resolveDeepLink } from '../lib/deepLinks';
import { hydrateNetwork, setNetwork } from '../lib/network';

const units = (n: number) => BigInt(Math.round(n * 1e7));
const xlm = { code: 'XLM', issuer: null, name: 'Stellar Lumens', account: units(9985), spending: units(9984), wallet: 0n, usd: 0.12 };
const now = (more: object = {}) => ({ network: 'testnet', account: mockMe, wallet: null, walletShut: null, walletRead: true, fee: 100n, callRoom: units(0.05), coins: [xlm], ...more });
const quote = (more: object = {}) => ({
  network: 'testnet', account: mockMe, wallet: null, to: { address: mockAda, kind: 'account', name: null, request: null, behind: null }, asset: { code: 'XLM', issuer: null },
  amount: units(25), memo: null, from: 'spending', fee: '0.00001 XLM', keeps: units(9960), opens: false, note: null, numbered: null, passkey: true, ...more,
});
const settle = async (times = 6) => {
  for (let i = 0; i < times; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
};
const drawn: ReturnType<typeof draw>[] = [];
const open = async (phone?: typeof SMALL) => {
  const tree = draw(<SendRoute />, phone);
  drawn.push(tree);
  await settle();
  return tree;
};
const type = (tree: ReturnType<typeof draw>, keys: string) => [...keys].forEach((key) => press(tree, `key-${key}`));
const disabled = (tree: ReturnType<typeof draw>, id: string) => byId(tree, id)!.props.accessibilityState.disabled;

beforeAll(() => hydrateNetwork());
beforeEach(() => {
  mockParams = {};
  mockAlready = null;
  mockContacts = [{ id: 'a', name: 'Ada', address: mockAda }];
  jest.clearAllMocks();
  mockRead.mockResolvedValue(now());
  mockQuote.mockResolvedValue({ ok: true, quote: quote() });
  mockSettle.mockResolvedValue(null);
});

afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));

it('has room on the most common phone for whom it is for, with the row of parts still there; a smaller one gives that row up', async () => {
  textSize(1);
  const seen = async (phone: typeof SMALL) => {
    const tree = await open(phone);
    type(tree, '25');
    return [Object.assign({}, ...[byId(tree, 'send-amount')!.props.style].flat(Infinity)).height, !!byId(tree, 'part-50'), !!byId(tree, 'send-to')];
  };
  expect(await seen(COMMON)).toEqual([Math.ceil(91 * 1.14), true, true]);
  expect(await seen(SMALL)).toEqual([Math.ceil(72 * 1.14), false, true]);
});
it('asks for an amount, then for whom, and only then can be checked', async () => {
  const tree = await open();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Send money', 'Test money', '9,984 XLM available', 'Type an amount']));
  expect(disabled(tree, 'send-check')).toBe(true);
  type(tree, '25');
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['25', '≈ $3.00', 'Who is it for?']));
  press(tree, 'send-check');
  await settle();
  press(tree, 'contact-a');
  await settle();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Ada', 'Check it']));
});

it.each([undefined, SMALL])('shows the whole of it before it is signed, and the same place turns to sent', async (phone) => {
  mockParams = { to: mockAda, amount: '25' };
  mockSend.mockImplementation(async (_q, _d, told) => {
    const ended = { is: 'sent', network: 'testnet', hash: 'ab', link: 'https://stellar.expert/x', value: undefined };
    told(ended);
    return ended;
  });
  const tree = await open(phone);
  press(tree, 'send-check');
  await settle();
  const words = wordsOf(tree);
  expect(words).toEqual(expect.arrayContaining(['Check it', 'Ada', 'Stellar Testnet', '0.00001 XLM', '9,960 XLM', 'It arrives in seconds, and it can’t be undone.', 'Confirm with your passkey']));
  expect(words.join('')).toContain(mockAda.match(/.{4}/g)!.join(''));
  press(tree, 'send-submit');
  await settle();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Money sent', 'Ada has it', 'See it on Stellar’s ledger', 'Done']));
  expect(mockSend).toHaveBeenCalledTimes(1);
});

it('two quick presses pay once', async () => {
  mockParams = { to: mockAda, amount: '25' };
  const tree = await open();
  press(tree, 'send-check');
  await settle();
  // The first has not even said that it began.
  mockSend.mockImplementation(() => new Promise(() => undefined));
  press(tree, 'send-submit');
  press(tree, 'send-submit');
  expect(mockSend).toHaveBeenCalledTimes(1);
});

it('offers a photo only where the phone can read one, and says what is wrong with it', async () => {
  const tree = await open();
  press(tree, 'send-to');
  await settle(1);
  expect(byId(tree, 'to-photo')).toBeUndefined();
  const say = (it: object) => act(() => byId(tree, 'photo-reader')!.props.onMessage({ nativeEvent: { data: JSON.stringify(it) } }));
  say({ can: true });
  const { getDocumentAsync } = jest.requireMock('expo-document-picker');
  getDocumentAsync.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///x.png', mimeType: 'image/png' }] });
  press(tree, 'to-photo');
  await settle(3);
  say({ id: 1, text: '' });
  await settle(2);
  expect(wordsOf(tree)).toContain('No QR code found in the image. Try a clearer photo.');
  press(tree, 'to-photo');
  await settle(3);
  say({ id: 2, text: mockAda });
  await settle(3);
  expect(wordsOf(tree)).toContain('Ada');
  expect(byId(tree, 'to-sheet')).toBeUndefined();
});

it('never offers more than there is', async () => {
  const tree = await open();
  type(tree, '9999');
  expect(wordsOf(tree)).toContain('More than you have');
  expect(disabled(tree, 'send-check')).toBe(true);
  press(tree, 'part-100');
  expect(wordsOf(tree)).toContain('9984');
});

it('a refusal says why and nothing moved; a closed prompt says nothing', async () => {
  mockParams = { to: mockAda, amount: '25' };
  mockSend.mockImplementationOnce(async (_q, _d, told) => (told({ is: 'cancelled', message: 'x' }), { is: 'cancelled' }));
  const tree = await open();
  press(tree, 'send-check');
  await settle();
  press(tree, 'send-submit');
  await settle();
  expect(byId(tree, 'answer')).toBeUndefined();
  mockSend.mockImplementationOnce(async (_q, _d, told) => (told({ is: 'refused', message: 'This address needs a memo.' }), { is: 'refused' }));
  press(tree, 'send-submit');
  await settle();
  expect(wordsOf(tree)).toContain('This address needs a memo.');
  expect(disabled(tree, 'send-submit')).toBe(false);
});

it('a lost answer cannot be pressed again, and turns to sent when the network says so', async () => {
  jest.useFakeTimers();
  try {
    mockParams = { to: mockAda, amount: '25' };
    mockSend.mockImplementation(async (_q, _d, told) => (told({ is: 'unknown', hash: 'ab'.repeat(32), link: 'https://stellar.expert/x', until: 1, message: 'It may still have gone through.' }), { is: 'unknown' }));
    const tree = draw(<SendRoute />);
    drawn.push(tree);
    const run = async (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    await run(50);
    press(tree, 'send-check');
    await run(50);
    press(tree, 'send-submit');
    await run(50);
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Not known yet', 'It may still have gone through.']));
    expect(disabled(tree, 'send-submit')).toBe(true);
    expect(byId(tree, 'send-change')).toBeUndefined();
    mockSettle.mockResolvedValue('went-through');
    await run(3_100);
    expect(wordsOf(tree)).toContain('Money sent');
  } finally {
    jest.useRealTimers();
  }
});

it('a pay link fills in everything, and says when another sum is paid than was asked', async () => {
  mockParams = { link: `https://app.useveilapp.xyz/pay/${mockNumbered}?n=testnet&asset=XLM&amount=5&for=Rent` };
  const tree = await open();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['5', 'Ada', 'For “Rent”', 'Check it']));
  type(tree, '0');
  expect(wordsOf(tree)).toContain('You were asked for 5 XLM. This pays 50 XLM.');
});

it('a request that opened the app has the memo it was made with', async () => {
  const uri = `web+stellar:pay?destination=${mockAda}&amount=3&memo=${encodeURIComponent('INV&77 50%')}`;
  // The first decoding is the router's own; the ones after it change nothing.
  mockParams = { link: decodeURIComponent(resolveDeepLink(uri).split('uri=')[1]) };
  expect(decodeURIComponent(mockParams.link)).toBe(mockParams.link);
  const tree = await open();
  press(tree, 'send-check');
  await settle();
  expect(mockQuote).toHaveBeenCalledWith(expect.objectContaining({ typed: '3', memo: expect.objectContaining({ text: 'INV&77 50%' }) }));
});

it('a link that is not right fills in nothing and says why', async () => {
  mockParams = { to: mockAda, amount: '5', asset: 'USDC' };
  const tree = await open();
  expect(byId(tree, 'send-refused')).toBeDefined();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Name, address or code', 'Type an amount']));
});

it('money in the wallet pays a plain address, and is moved first for one with a number', async () => {
  mockRead.mockResolvedValue(now({ wallet: mockWallet, coins: [{ ...xlm, account: units(6), spending: units(5), wallet: units(40) }] }));
  mockParams = { to: mockAda, amount: '20' };
  let tree = await open();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['40 XLM available', 'Check it']));
  mockParams = { to: mockNumbered, amount: '20' };
  tree = await open();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['5 XLM available', '40 XLM more is in your wallet', 'Move it first']));
  press(tree, 'send-check');
  await settle();
  expect(wordsOf(tree)).toContain('Move 15.03 XLM?');
});

it('says that the website holds the rest, instead of a way that cannot work', async () => {
  mockRead.mockResolvedValue(now({ wallet: mockWallet, walletShut: 'Open it on the website.', coins: [{ ...xlm, account: units(6), spending: units(5), wallet: units(40) }] }));
  const tree = await open();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['5 XLM available', '40 XLM more is in your wallet. Open it on the website.']));
  expect(byId(tree, 'send-move')).toBeUndefined();
});

it('a balance that could not be read is not shown as nothing', async () => {
  mockRead.mockRejectedValue(new Error('Network request failed'));
  const tree = await open();
  expect(byId(tree, 'send-trouble')).toBeDefined();
  expect(wordsOf(tree).some((w) => /available/.test(w))).toBe(false);
});

it('a link for the other network fills nothing in, and says why', async () => {
  mockRead.mockResolvedValue(now());
  for (const params of [
    { link: `web+stellar:pay?destination=${mockAda}&amount=3&network_passphrase=Public%20Global%20Stellar%20Network%20%3B%20September%202015` },
    { to: mockAda, amount: '3', network: 'mainnet' },
    { to: mockAda, amount: '3', n: 'mainnet' },
  ] as Record<string, string>[]) {
    mockParams = params;
    const tree = await open();
    expect(wordsOf(tree).join(' ')).toContain('This request is for mainnet, and your wallet is on the test network now.');
    expect(byId(tree, 'send-check')!.props.accessibilityState.disabled).toBe(true);
  }
  mockParams = { to: mockAda, amount: '3', network: 'testnet' };
  expect(wordsOf(await open()).join(' ')).not.toContain('This request is for');
});

it('does not speak of a passkey when the wallet has none', async () => {
  mockParams = { to: mockAda, amount: '25' };
  mockQuote.mockResolvedValue({ ok: true, quote: quote({ passkey: false }) });
  const tree = await open();
  press(tree, 'send-check');
  await settle();
  expect(wordsOf(tree)).toContain('Send it');
  expect(wordsOf(tree)).not.toContain('Confirm with your passkey');
});

describe('a pay link', () => {
  const link = (network: string, amount: number) => `https://app.useveilapp.xyz/pay/${mockNumbered}?n=${network}&asset=XLM&amount=${amount}`;
  const part = (came: number) => ({ state: 'part', deposits: [], others: [], totals: { XLM: units(came) } });

  it('that was paid in part begins with what is left of it, and says so', async () => {
    mockParams = { link: link('testnet', 5) };
    mockAlready = part(2);
    const tree = await open();
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['3', '2 XLM of it came in already.', 'You were asked for 5 XLM. This pays 3 XLM.']));
  });

  it('for real money begins with as much as is paid at a time, and all of it is no more', async () => {
    await setNetwork('mainnet');
    try {
      mockParams = { link: link('mainnet', 25) };
      const tree = await open();
      expect(wordsOf(tree)).toEqual(expect.arrayContaining(['10', 'While this is new, Veil pays at most 10 XLM at a time, so you pay this in parts.']));
      press(tree, 'part-50');
      expect(wordsOf(tree)).toContain('You were asked for 25 XLM. This pays 5 XLM.');
      press(tree, 'part-100');
      expect(wordsOf(tree)).toContain('You were asked for 25 XLM. This pays 10 XLM.');
    } finally {
      await setNetwork('testnet');
    }
  });
});
