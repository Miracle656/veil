/** Making a money link and the list of them: what the screens say, and what they ask of the service. */
import { BackHandler, Share } from 'react-native';

import { act, byId, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import ClaimLinksScreen from '../app/claim-links';
import { SendLink } from '../components/money/SendLink';
import { costOf, type LinksNow } from '../services/moneyLink';

const mockPush = jest.fn();
const mockCopy = jest.fn(async (_text: string) => true);
jest.mock('expo-clipboard', () => ({ setStringAsync: (text: string) => mockCopy(text) }));
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { push: (...a: unknown[]) => mockPush(...a), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true, colors: {} }) }));
jest.mock('../components/WalletProvider', () => ({ useWallet: () => ({ wallet: { deploy: jest.fn() } }) }));
jest.mock('../components/money/Little', () => ({ LittleCard: () => null }));

const mockMe = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
let mockXlm: bigint;
let mockXlmInWallet: bigint;
jest.mock('../services/send', () => ({
  ...jest.requireActual('../services/send'),
  readSend: async () => ({
    network: 'testnet', account: mockMe, wallet: 'C', walletShut: null, walletRead: true, fee: 100n, callRoom: 0n, lines: [`USDC:${jest.requireActual('../lib/assets').USDC_TESTNET_ISSUER}`],
    coins: [
      { code: 'XLM', issuer: null, name: 'Stellar Lumens', account: mockXlm, spending: mockXlm, wallet: mockXlmInWallet, usd: null },
      { code: 'USDC', issuer: jest.requireActual('../lib/assets').USDC_TESTNET_ISSUER, name: 'USD Coin', account: 2_000_000_000n, spending: 2_000_000_000n, wallet: 0n, usd: 1 },
      { code: 'USDC', issuer: mockMe, name: 'Another', account: 1n, spending: 1n, wallet: 0n, usd: null },
    ],
  }),
}));
let mockLinks: LinksNow;
const mockMake = jest.fn();
const mockBack = jest.fn();
const mockReady = jest.fn();
const mockShow = jest.fn();
const mockOldBack = jest.fn();
jest.mock('../services/takeLink', () => ({ takeOldBack: (...a: unknown[]) => mockOldBack(...a) }));
jest.mock('../services/moneyLink', () => ({
  ...jest.requireActual('../services/moneyLink'),
  readLinks: async () => mockLinks,
  makeLink: (...a: unknown[]) => mockMake(...a),
  takeBack: (...a: unknown[]) => mockBack(...a),
  getReady: (...a: unknown[]) => mockReady(...a),
  showLink: (...a: unknown[]) => mockShow(...a),
}));

let tree: Tree | null = null;
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((ok) => setTimeout(ok, 2)));
};
const open = async (screen: React.ReactElement) => {
  await act(async () => {
    tree = draw(screen);
  });
  await settle();
  return tree!;
};
const says = () => wordsOf(tree!).join(' ');
const tap = async (id: string) => {
  press(tree!, id);
  await settle();
};
const CODE = '9hb49quAnHYENiZW69YDuPR65';
const url = `https://app.useveilapp.xyz/mt#${CODE}.For_the_taxi`;
const made = { network: 'testnet', url, note: 'For the taxi', address: 'GA', coin: 'USDC', amount: 50_000_000n };

beforeEach(() => {
  [mockXlm, mockXlmInWallet] = [100_000_000n, 0n];
  mockLinks = { network: 'testnet', account: mockMe, links: [], old: [] };
  for (const mock of [mockPush, mockMake, mockBack, mockReady, mockShow, mockOldBack]) mock.mockReset();
  mockMake.mockResolvedValue({ is: 'sent', value: made });
});
afterEach(() => act(() => tree?.unmount()));

describe('making one', () => {
  it('says what goes with the money and that it stays with whoever takes it, and makes it', async () => {
    await open(<SendLink amount="5" asset="USDC" />);
    await tap('send-link-next');
    expect(says()).toContain('3.5 XLM, to start with');
    expect(says()).toContain('The 3.5 XLM opens an account for somebody who has none. Whoever takes the link keeps it.');
    expect(says()).toContain('Until then you can take it back at any time.');
    await tap('send-submit');
    expect(mockMake).toHaveBeenCalledWith({ network: 'testnet', account: mockMe, coin: 'USDC', amount: 50_000_000n, note: '', forNew: true }, expect.any(Function));
    expect(says()).toContain('Anyone with this link can take\u00A0it.');
  });
  it('shows the whole link to read, and what is said with it', async () => {
    await open(<SendLink amount="5" asset="USDC" />);
    await tap('send-link-next');
    await tap('send-submit');
    expect(wordsOf(tree!)).toEqual(expect.arrayContaining(['https://app.useveilapp.xyz/mt#', CODE, 'With your note: “For the taxi”']));
  });
  it('shares one short line and the link, and copies the link alone', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    await open(<SendLink amount="5" asset="USDC" />);
    await tap('send-link-next');
    await tap('send-submit');
    await tap('send-link-share');
    expect(share.mock.calls[0][0]).toMatchObject({ message: `5 USDC of test money for you. Open the link to take it.\n${url}` });
    await tap('send-link-copy');
    expect(mockCopy).toHaveBeenCalledWith(url);
    act(() => tree!.unmount());
    mockMake.mockResolvedValue({ is: 'sent', value: { ...made, network: 'mainnet' } });
    await open(<SendLink amount="5" asset="USDC" />);
    await tap('send-link-next');
    await tap('send-submit');
    await tap('send-link-share');
    expect(share.mock.calls[1][0]).toMatchObject({ message: `5 USDC for you. Open the link to take it.\n${url}` });
  });
  it('leaves the XLM out for somebody who has a wallet, and says what that means', async () => {
    await open(<SendLink amount="5" asset="USDC" />);
    await tap('send-link-next');
    await tap('send-link-who-Has Veil');
    expect(says()).toContain('Only for somebody whose Veil has some XLM in it already. Not sure? Choose “No wallet yet”.');
    expect(says()).toContain('2 XLM, comes back');
    await tap('send-submit');
    expect(mockMake.mock.calls[0][0]).toMatchObject({ forNew: false });
  });
  it('says why not on the button', async () => {
    await open(<SendLink amount="101" asset="USDC" />);
    expect(says()).toContain('At most 100 USDC');
    act(() => tree!.unmount());
    mockXlm = 10_000_000n;
    await open(<SendLink amount="5" asset="USDC" />);
    expect(says()).toMatch(/It needs 2\.60\d* XLM too/);
    expect(mockMake).not.toHaveBeenCalled();
  });
  it('without enough XLM for a new account it can still be made for somebody with a wallet', async () => {
    mockXlm = 30_000_000n;
    await open(<SendLink amount="5" asset="USDC" />);
    await tap('send-link-next');
    await tap('send-submit');
    expect(mockMake).not.toHaveBeenCalled();
    expect(says()).toMatch(/It needs 3\.50\d* XLM too\. Put more XLM in, or choose “Has Veil”\./);
    await tap('send-link-who-Has Veil');
    await tap('send-submit');
    expect(mockMake).toHaveBeenCalledTimes(1);
  });
  it('offers the XLM that is in the wallet’s contract first', async () => {
    [mockXlm, mockXlmInWallet] = [10_000_000n, 90_000_000n];
    await open(<SendLink amount="5" asset="USDC" />);
    expect(says()).toContain('Move it first');
    await tap('send-link-next');
    expect(says()).toContain('A link needs XLM beside the money');
  });
  it('offers it only when it is enough for the link, with what the move takes', async () => {
    const { start, kept, fee } = costOf('USDC', true, 'testnet');
    mockXlm = 30_000_000n;
    for (const [more, label] of [[300_000n, 'Move it first'], [299_999n, 'Check it']] as const) {
      mockXlmInWallet = start + kept + fee - mockXlm + more;
      await open(<SendLink amount="5" asset="USDC" />);
      expect(says()).toContain(label);
      act(() => tree!.unmount());
    }
  });
});

describe('the list', () => {
  const row = { number: '1', coin: 'USDC' as const, start: 35_000_000n, at: Date.now() };
  it('shows what became of each, and offers the money back only where it is still there', async () => {
    mockLinks.links = [
      { ...row, address: 'GA', amount: 50_000_000n, note: 'For the taxi', is: 'open' },
      { ...row, address: 'GB', amount: 10_000_000n, note: null, is: 'taken' },
      { ...row, address: 'GC', amount: 20_000_000n, note: null, is: 'back' },
      { ...row, address: 'GD', amount: 30_000_000n, note: null, is: 'sent' },
    ];
    mockBack.mockResolvedValue({ is: 'sent', value: { coin: 'USDC', amount: 50_000_000n, xlm: 35_000_000n } });
    await open(<ClaimLinksScreen />);
    for (const words of ['Not taken yet', '“For the taxi”', 'Somebody took it', 'You took it back', 'Not confirmed yet']) expect(says()).toContain(words);
    for (const id of ['back-GB', 'back-GC', 'back-GD', 'show-GD']) expect(byId(tree!, id)).toBeUndefined();
    await tap('back-GA');
    expect(mockBack).toHaveBeenCalledWith({ network: 'testnet', account: mockMe }, expect.objectContaining({ address: 'GA' }), expect.any(Function));
    expect(says()).toContain('5 USDC and 3.5 XLM are back.');
  });
  it('shows a link again, and goes back to the list', async () => {
    const heard = jest.spyOn(BackHandler, 'addEventListener');
    mockLinks.links = [{ ...row, address: 'GA', amount: 50_000_000n, note: null, is: 'open' }];
    mockShow.mockResolvedValue({ is: 'sent', value: made });
    await open(<ClaimLinksScreen />);
    await tap('show-GA');
    expect(byId(tree!, 'send-link-qr')).toBeDefined();
    expect(wordsOf(tree!)).toContain(CODE);
    // Android's back button goes to the list, as the arrow does.
    const pressed = heard.mock.calls.filter(([name]) => name === 'hardwareBackPress').at(-1)?.[1];
    expect(pressed).toBeDefined();
    await act(async () => void pressed!());
    expect(byId(tree!, 'claim-links-screen')).toBeDefined();
  });
  it('an older link is made ready for somebody without a wallet, and comes back when its time is over', async () => {
    const old = { coin: 'USDC' as const, amount: 10_000_000n, claimant: 'G', until: Date.UTC(2027, 0, 1, 12) / 1000, unshared: false };
    mockLinks.old = [{ ...old, id: 'one', is: 'waiting', xlm: 0n }, { ...old, id: 'two', is: 'over', xlm: 0n }];
    mockReady.mockResolvedValue({ is: 'sent', value: undefined });
    await open(<ClaimLinksScreen />);
    expect(says()).toContain('To have it back before 1 January 2027, open the link yourself.');
    expect(byId(tree!, 'back-one')).toBeUndefined();
    expect(byId(tree!, 'back-two')).toBeDefined();
    await tap('ready-one');
    expect(says()).toContain('Anybody with the link can take it now');
  });
  it('an older link with XLM of yours in it says how all of it comes back, and what the button leaves', async () => {
    const old = { coin: 'USDC' as const, amount: 10_000_000n, claimant: 'G', until: 1, is: 'over' as const, xlm: 35_000_000n };
    mockLinks.old = [{ ...old, id: 'sent', unshared: false }, { ...old, id: 'here', unshared: true }];
    await open(<ClaimLinksScreen />);
    expect(says()).toContain('Open the link yourself, and all of it comes back, with the 3.5 XLM that got it ready.');
    expect(says()).toContain('Take back only 1 USDC');
    mockOldBack.mockResolvedValueOnce({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n, xlm: 0n, left: 35_000_000n } });
    await tap('back-sent');
    expect(says()).toContain('1 USDC is back. 3.5 XLM is still in the link. Open the link yourself to have that too.');
    mockOldBack.mockResolvedValueOnce({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n, xlm: 35_000_000n } });
    await tap('back-here');
    expect(says()).toContain('1 USDC and 3.5 XLM are back.');
    expect(mockOldBack).toHaveBeenLastCalledWith({ network: 'testnet', account: mockMe }, expect.objectContaining({ id: 'here' }), expect.any(Function));
  });
  it('says so when there are none', async () => {
    await open(<ClaimLinksScreen />);
    expect(byId(tree!, 'claim-links-empty-list')).toBeDefined();
  });
});
