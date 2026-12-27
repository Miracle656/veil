/** Making a money link and the list of them: what the screens say, and what they ask of the service. */
import { BackHandler, Share } from 'react-native';

import { act, byId, COMMON, draw, press, textSize, wordsOf, type Tree } from '../components/kit/testing';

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
/** The XLM that is free in the spending account. */
let mockXlm: bigint;
let mockXlmInWallet: bigint;
let mockUsdc: bigint;
let mockUsdcInWallet: bigint;
/** The balance is not read before this. */
let mockFirst: Promise<void> | null = null;
/** What the reading says besides. */
let mockMore: object = {};
jest.mock('../services/send', () => ({
  ...jest.requireActual('../services/send'),
  readSend: async () => (await mockFirst, {
    network: 'testnet', account: mockMe, wallet: 'C', walletShut: null, walletRead: true, fee: 100n, callRoom: 0n, lines: [`USDC:${jest.requireActual('../lib/assets').USDC_TESTNET_ISSUER}`],
    coins: [
      { code: 'XLM', issuer: null, name: 'Stellar Lumens', account: mockXlm, spending: mockXlm > 100n ? mockXlm - 100n : 0n, wallet: mockXlmInWallet, usd: null },
      { code: 'USDC', issuer: jest.requireActual('../lib/assets').USDC_TESTNET_ISSUER, name: 'USD Coin', account: mockUsdc, spending: mockUsdc, wallet: mockUsdcInWallet, usd: 1 },
      { code: 'USDC', issuer: mockMe, name: 'Another', account: 1n, spending: 1n, wallet: 0n, usd: null },
    ],
    ...mockMore,
  }),
}));
/** A move out of the wallet, which takes all that it may cost. */
const mockMove = jest.fn(async ({ unmade, lines }: { unmade?: boolean; lines: string[] }, { coin, amount }: { coin: string; amount: bigint }) => {
  mockXlm -= 300_000n + (unmade ? 1_200_000n : 0n) + (coin === 'USDC' && !lines.length ? 5_100_000n : 0n);
  if (mockXlm < 0n) throw new Error('There is too little XLM for this move.');
  if (coin === 'USDC') [mockUsdc, mockUsdcInWallet] = [mockUsdc + amount, mockUsdcInWallet - amount];
  else [mockXlm, mockXlmInWallet] = [mockXlm + amount, mockXlmInWallet - amount];
  mockMore = coin === 'USDC' || lines.length ? {} : { lines };
  return { is: 'sent' };
});
jest.mock('../services/money', () => ({ ...jest.requireActual('../services/money'), moveFromWallet: (...a: Parameters<typeof mockMove>) => mockMove(...a) }));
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
const open = async (screen: React.ReactElement, phone?: typeof COMMON) => {
  await act(async () => {
    tree = draw(screen, phone);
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
  [mockXlm, mockXlmInWallet, mockUsdc, mockUsdcInWallet] = [100_000_000n, 0n, 2_000_000_000n, 0n];
  mockFirst = null;
  mockMore = {};
  mockMove.mockClear();
  mockLinks = { network: 'testnet', account: mockMe, links: [], old: [] };
  for (const mock of [mockPush, mockMake, mockBack, mockReady, mockShow, mockOldBack]) mock.mockReset();
  mockMake.mockResolvedValue({ is: 'sent', value: made });
});
afterEach(() => act(() => tree?.unmount()));

describe('making one', () => {
  it('reads a balance that could not be read again by the button of the page', async () => {
    let read = () => {};
    mockFirst = Promise.reject(new Error('Network request failed'));
    await open(<SendLink amount="5" asset="USDC" />);
    expect(wordsOf(tree!).filter((w) => w === 'Try again')).toHaveLength(1);
    mockFirst = new Promise((ok) => (read = ok));
    await tap('send-link-next');
    expect(says()).toContain('Reading your balance');
    read();
    await settle();
    expect(says()).toContain('Check it');
  });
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

describe('money in both places', () => {
  const units = (n: number) => BigInt(Math.round(n * 1e7));
  const label = () => byId(tree!, 'send-link-next')!.props.accessibilityLabel as string;
  const dead = () => !!byId(tree!, 'send-link-next')!.props.accessibilityState.disabled;
  const typed = () => Number(/^Amount: (\S+)/.exec(byId(tree!, 'send-amount')!.props.accessibilityLabel)![1]);
  /** Moves for as long as the button says so: what the sheet asks and what is said after it, and then the button. */
  const through = async () => {
    const said: string[] = [];
    for (let moves = 0; label() === 'Move it first' && moves < 4; moves++) {
      await tap('send-link-next');
      said.push(...wordsOf(tree!).filter((w) => /^Move .*\?$/.test(w)));
      await tap('move-first-go');
      said.push(byId(tree!, 'said')!.children.join(''));
    }
    return [...said, label()];
  };
  const READY = 'It is moved, and ready to send.';
  const THEN = 'The XLM is moved. Now move the USDC.';

  it.each([2.9, 3, 5, 20, 60])('of %s XLM all that is offered goes into a link for somebody new, and leaves enough for a move out of the wallet', async (free) => {
    mockXlm = units(free);
    await open(<SendLink asset="XLM" />);
    await tap('part-100');
    expect(label()).toBe('Check it');
    await tap('send-link-next');
    await tap('send-submit');
    expect(mockMake.mock.calls[0][0]).toMatchObject({ coin: 'XLM', forNew: true });
    const left = mockXlm - mockMake.mock.calls[0][0].amount - units(1.5);
    expect(left).toBeGreaterThanOrEqual(units(0.03));
    expect(left).toBeLessThanOrEqual(units(0.08));
  });
  it('offers no part of XLM where that would be less than nothing', async () => {
    mockXlm = units(1.53);
    await open(<SendLink asset="XLM" />);
    expect(says()).toContain('0.02998 XLM available');
    await tap('part-100');
    expect(typed()).toBe(0);
  });
  it('a link of XLM takes any sum that goes with what opens an account, and names that for one step more', async () => {
    mockXlm = units(10);
    await open(<SendLink amount="8.49998" asset="XLM" />);
    expect([label(), dead()]).toEqual(['Check it', false]);
    act(() => tree!.unmount());
    await open(<SendLink amount="8.4999801" asset="XLM" />);
    expect([label(), dead()]).toEqual(['It needs 1.50002 XLM more', true]);
  });
  it.each([
    // XLM here and in the wallet, USDC here and in the wallet. A link of USDC takes 3.50004 XLM for somebody new and 2.60006 for somebody with Veil.
    ['XLM for a link of XLM', '2 XLM', [1, 20, 0, 0], ['Move 2.53002 XLM?', READY, 'Check it']],
    ['USDC', '5 USDC', [10, 0, 1, 25], ['Move 4 USDC?', READY, 'Check it']],
    ['XLM and then USDC', '5 USDC', [1, 10, 0, 25], ['Move 2.56004 XLM?', THEN, 'Move 5 USDC?', READY, 'Check it']],
    ['as much XLM as somebody with Veil needs', '5 USDC', [1, 2, 0, 25], ['Move 1.66006 XLM?', THEN, 'Move 5 USDC?', READY, 'Check it']],
    ['nothing without the XLM for it', '5 USDC', [1, 0, 0, 25], ['It needs 2.63006 XLM too']],
    ['nothing while the move would take the XLM of the link', '5 USDC', [2.62, 0, 0, 25], ['It needs 2.63006 XLM too']],
    ['nothing without the XLM for a move', '5 XLM', [0.02, 20, 0, 0], ['It needs 0.03 XLM too']],
    ['nothing for more than there is', '30 USDC', [1, 0, 4, 25], ['More than you have']],
    ['nothing for more XLM than there is', '21 XLM', [1, 20, 0, 0], ['More than you have']],
    ['nothing for a sum that no link takes', '101 USDC', [10, 0, 0, 200], ['At most 100 USDC']],
    ['nothing for one that is too small', '0.5 XLM', [1, 20, 0, 0], ['At least 1 XLM']],
  ] as [string, string, number[], string[]][])('moves all that is missing, or says what is nowhere: %s', async (_what, asked, money, words) => {
    const [amount, asset] = asked.split(' ');
    [mockXlm, mockXlmInWallet, mockUsdc, mockUsdcInWallet] = money.map(units);
    await open(<SendLink amount={amount} asset={asset} />);
    if (words.length === 1) expect(dead()).toBe(true);
    expect(await through()).toEqual(words);
    expect(dead()).toBe(words.length === 1);
    expect(mockMove).toHaveBeenCalledTimes((words.length - 1) / 2);
  });
  it.each([
    // The move of USDC turns it on, and is the first use of the wallet, as every move out of this one is.
    ['5 USDC', [0, 0, 0, 50], 'It needs 4.26006 XLM too', ['Move 5 USDC?', READY, 'Check it']],
    ['5 XLM', [0, 50, 0, 0], 'It needs 1.15 XLM too', ['Move 6.50002 XLM?', READY, 'Check it']],
  ] as const)('names the 1 XLM that opens the spending account with the rest, and goes on once it is there: %s', async (asked, money, named, words) => {
    const [amount, asset] = asked.split(' ');
    [mockXlm, mockXlmInWallet, mockUsdc, mockUsdcInWallet] = money.map(units);
    mockMore = { unopened: true, unmade: true, lines: [] };
    await open(<SendLink amount={amount} asset={asset} />);
    expect([label(), dead()]).toEqual([named, true]);
    act(() => tree!.unmount());
    // 1 of it stays in the account.
    mockXlm = units(parseFloat(named.replace(/^\D+/, '')) - 1);
    mockMore = { unmade: true, lines: [] };
    await open(<SendLink amount={amount} asset={asset} />);
    expect(await through()).toEqual(words);
    expect(dead()).toBe(false);
  });
  it.each([
    ['5 USDC', [1, 0, 0, 25], {}, 'It needs 2.63006 XLM too'],
    ['5 USDC', [1, 0, 20, 0], {}, 'It needs 2.60006 XLM too'],
    ['5 XLM', [0.02, 20, 0, 0], {}, 'It needs 0.03 XLM too'],
    ['5 USDC', [0, 0, 0, 50], { unopened: true, unmade: true, lines: [] }, 'It needs 4.26006 XLM too'],
  ] as [string, number[], object, string][])('leads to where XLM comes in when there is too little of it, and moves nothing before: %s with %j', async (asked, money, more, named) => {
    const [amount, asset] = asked.split(' ');
    [mockXlm, mockXlmInWallet, mockUsdc, mockUsdcInWallet] = money.map(units);
    mockMore = more;
    await open(<SendLink amount={amount} asset={asset} />, COMMON);
    expect([label(), dead()]).toEqual([named, true]);
    expect(says()).not.toContain('more is in your wallet');
    press(tree!, 'Put more XLM in first. Receive');
    expect(mockPush.mock.calls).toEqual([['/receive']]);
  });
  it.each([
    ['there is enough of it', '5 USDC', [10, 0, 20, 0], {}],
    ['some is moved first', '5 USDC', [1, 10, 0, 25], {}],
    ['the coin is what there is too little of', '30 USDC', [1, 0, 4, 25], {}],
    ['more XLM is typed than there is', '5 XLM', [1, 0, 0, 0], {}],
    ['the wallet could not be read', '5 USDC', [1, 0, 20, 0], { walletRead: false }],
    ['the form says that it is in a wallet of the website', '5 USDC', [1, 9, 20, 0], { walletShut: 'Open it on the website.' }],
    ['nothing is typed', ' USDC', [1, 0, 20, 0], {}],
  ] as [string, string, number[], object][])('and does not when %s', async (_what, asked, money, more) => {
    const [amount, asset] = asked.split(' ');
    [mockXlm, mockXlmInWallet, mockUsdc, mockUsdcInWallet] = money.map(units);
    mockMore = more;
    await open(<SendLink amount={amount} asset={asset} />, COMMON);
    expect(says()).not.toContain('Put more XLM in first');
  });
  it('after the least that a link of USDC takes, the check says whom it can be for', async () => {
    [mockXlm, mockUsdc] = [units(2.60006), units(5)];
    await open(<SendLink amount="5" asset="USDC" />);
    await tap('send-link-next');
    expect(says()).toContain('It needs 3.50004 XLM too. Put more XLM in, or choose “Has Veil”.');
    await tap('send-link-who-Has Veil');
    await tap('send-submit');
    expect(mockMake.mock.calls[0][0]).toMatchObject({ forNew: false });
  });
  it('of a link of XLM the check does not point to the kind that takes more', async () => {
    mockXlm = units(4);
    await open(<SendLink amount="2.4" asset="XLM" />);
    await tap('send-link-next');
    await tap('send-link-who-Has Veil');
    expect(says()).toContain('It needs 2.10004 XLM more.');
    expect(says()).not.toContain('choose “Has Veil”');
  });
  it.each([
    [1, 103, 72],
    [1.3, 89, 72],
  ])('with text at %s the amount leaves room for the row of the wallet on the most common phone', async (text, alone, beside) => {
    textSize(text);
    const size = () => Math.floor(Object.assign({}, ...[byId(tree!, 'send-amount')!.props.style].flat(Infinity)).height / 1.14);
    await open(<SendLink asset="USDC" />, COMMON);
    expect(size()).toBe(alone);
    act(() => tree!.unmount());
    mockUsdcInWallet = units(25);
    await open(<SendLink asset="USDC" />, COMMON);
    expect(says()).toContain('25 USDC more is in your wallet');
    expect(size()).toBe(beside);
  });
  it.each([
    // High, what is typed, and whether 25%, 50%, 75% and Max are there.
    [720, '', true],
    [720, '5', false],
    [915, '5', true],
  ])('on a small phone the parts make room for that row once something is typed (%s high, "%s")', async (height, amount, parts) => {
    mockUsdcInWallet = units(25);
    await open(<SendLink amount={amount} asset="USDC" />, { ...COMMON, frame: { ...COMMON.frame, height } });
    expect(says()).toContain('25 USDC more is in your wallet');
    expect(!!byId(tree!, 'part-50')).toBe(parts);
  });
  it('after a move the button waits for the balance, and then says what comes next', async () => {
    [mockXlm, mockXlmInWallet, mockUsdc, mockUsdcInWallet] = [1, 10, 0, 25].map(units);
    await open(<SendLink amount="5" asset="USDC" />);
    let read = () => {};
    mockFirst = new Promise((ok) => (read = ok));
    await tap('send-link-next');
    await tap('move-first-go');
    expect(byId(tree!, 'said')!.children.join('')).toBe(THEN);
    expect([label(), dead()]).toEqual(['Reading your balance', true]);
    read();
    await settle();
    expect([label(), dead()]).toEqual(['Move it first', false]);
    await tap('send-link-next');
    expect(says()).toContain('Move 5 USDC?');
  });
  describe('and what is said about the balance under what is available', () => {
    const NOT_COUNTED = 'What is in your wallet’s contract could not be read just now, so it is not counted.';
    const NOT_READ = 'Your wallet could not be read';
    it.each([
      ['USDC', '5 USDC', [10, 0, 2, 0], NOT_READ],
      ['the XLM for a link of USDC', '5 USDC', [2, 0, 20, 0], NOT_READ],
      ['XLM', '5 XLM', [2, 0, 0, 0], NOT_READ],
      ['XLM that is only just not enough', '5 XLM', [6, 0, 0, 0], NOT_READ],
      ['nothing: there is enough here', '5 USDC', [10, 0, 20, 0], 'Check it'],
      ['nothing: no link takes that much', '101 USDC', [10, 0, 200, 0], 'At most 100 USDC'],
    ])('says that the wallet could not be read where a sum may be in it: %s', async (_what, asked, money, button) => {
      const [amount, asset] = asked.split(' ');
      [mockXlm, mockXlmInWallet, mockUsdc, mockUsdcInWallet] = money.map(units);
      mockMore = { walletRead: false };
      await open(<SendLink amount={amount} asset={asset} />, COMMON);
      expect(wordsOf(tree!)).toContain(NOT_COUNTED);
      expect([label(), dead()]).toEqual([button, button !== 'Check it']);
    });
    it('names what a wallet that the website made holds, when more is typed than is here', async () => {
      const more = '25 USDC more is in your wallet. Open it on the website.';
      [mockUsdc, mockUsdcInWallet] = [units(4), units(25)];
      mockMore = { walletShut: 'Open it on the website.' };
      await open(<SendLink amount="5" asset="USDC" />, COMMON);
      expect(wordsOf(tree!)).toContain(more);
      expect([label(), dead()]).toEqual(['More than you have', true]);
      act(() => tree!.unmount());
      await open(<SendLink amount="3" asset="USDC" />, COMMON);
      expect(wordsOf(tree!)).not.toContain(more);
      expect(label()).toBe('Check it');
    });
    it('after a move, that the balance could not be read again', async () => {
      [mockXlm, mockXlmInWallet, mockUsdc, mockUsdcInWallet] = [10, 0, 0, 25].map(units);
      await open(<SendLink amount="5" asset="USDC" />);
      let fail = () => {};
      mockFirst = new Promise((_ok, no) => (fail = () => no(new Error('Stellar did not answer.'))));
      await tap('send-link-next');
      await tap('move-first-go');
      fail();
      await settle();
      expect(label()).toBe('Reading your balance');
      expect(says()).toContain('Veil could not read your balance just now, so this is from today, ');
    });
  });
  it('of money that is moved with nothing typed it only says that it is moved', async () => {
    mockUsdcInWallet = units(25);
    await open(<SendLink asset="USDC" />);
    await tap('25 USDC more is in your wallet. Move it');
    await tap('move-first-go');
    expect(byId(tree!, 'said')!.children.join('')).toBe('It is moved.');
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
