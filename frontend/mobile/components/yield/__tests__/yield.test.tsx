import { act, byId, draw, press, SMALL, wordsOf, type Tree } from '../../kit/testing';

let mockNetwork = 'testnet';
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => ({ back: jest.fn(), canGoBack: () => true, replace: jest.fn() }), useFocusEffect: (effect: () => void) => useEffect(() => effect(), [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../../../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children(mockNetwork) }));

const mockYield = { readYield: jest.fn(), readHowVeilKnows: jest.fn(), putIn: jest.fn(), takeOut: jest.fn(), move: jest.fn(), finishMove: jest.fn(), leaveMove: jest.fn(), lookUpMove: jest.fn(), quoteTestMoney: jest.fn(), getTestMoney: jest.fn(), readFee: jest.fn() };
jest.mock('../../../services/yield', () => {
  const real = jest.requireActual('../../../services/yield');
  return { ...real, ...Object.fromEntries(['readYield', 'readHowVeilKnows', 'putIn', 'takeOut', 'move', 'finishMove', 'leaveMove', 'lookUpMove', 'quoteTestMoney', 'getTestMoney', 'readFee'].map((name) => [name, (...args: unknown[]) => (mockYield as Record<string, jest.Mock>)[name](...args)])) };
});
const mockBefore = { readLentBefore: jest.fn(), takeOutLentBefore: jest.fn() };
jest.mock('../../../services/lentBefore', () => ({ readLentBefore: () => mockBefore.readLentBefore(), takeOutLentBefore: (...args: unknown[]) => mockBefore.takeOutLentBefore(...args) }));
const mockSettle = jest.fn();
jest.mock('../../../services/yieldSent', () => ({ ...jest.requireActual('../../../services/yieldSent'), settleSent: (...args: unknown[]) => mockSettle(...args) }));

import { deviceStore } from '../../../shared/lib/deviceStore';
import { forgetReads } from '../../../services/lastRead';
import { Yield } from '../Yield';

const U = 10_000_000n;
const ACCOUNT = 'GA4DQQI3PKY6EDNRSD7BEF7WOIQ5KBCXA62N4V5YANCKCGSWK5PIJCQE';
const HASH = 'ab'.repeat(32);
const place = (id: string, name: string, rate: number | null, held: bigint | null, over: object = {}) => ({
  place: { kind: 'pool', id, asset: 'USDC' },
  name,
  venue: { kind: 'pool', id, asset: 'USDC', name, unread: rate === null ? `${name} did not answer.` : null, status: 0, vault: null, figures: rate === null ? null : { rate, size: 1_000n * U, free: 500n * U, lentOut: 0.9261, held } },
  rate,
  held: rate === null ? null : held,
  closed: null,
  back: ['92% of the pool is lent out, and 500 USDC is free to take out now.'],
  ...over,
});
const all = (over: object = {}) => ({
  network: mockNetwork,
  account: ACCOUNT,
  coin: 'USDC (Blend test)',
  places: [place('A', 'TestnetV2', 0.3042, 4n * U), place('B', 'Testnet v2.1', 0.1815, 0n), place('C', 'DeFindex USDC vault', 0, 0n)],
  funds: { canHold: true, usdc: 10n * U, xlm: 100n * U },
  half: null,
  note: 'Rates are estimates.',
  ...over,
});
const label = (id: string, title: string, over: object = {}) => ({ id, title, text: `${title}, in full.`, reads: [{ command: 'stellar contract invoke', returned: '"4200000"', at: 0 }], working: null, links: [], unread: false, ...over });
const LABELS = [label('lent-out', '92.61% lent out'), label('size', '1,000.00 in, 500.00 free'), label('who-can-change', 'One key can change it'), label('oracle', "Oracle 248.87% above Veil's guard"), label('audits', 'Audited: Code4rena, Certora'), label('safety-fund', 'Safety fund takes 10% of interest'), label('code-hash', "Code matches Blend's release", { unread: true })];

let tree: Tree | null = null;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
};
async function show(phone?: typeof SMALL) {
  tree = draw(<Yield />, phone);
  await settle();
  return tree;
}
const does = async (name: string) => {
  press(tree!, name);
  await settle();
};
const words = () => wordsOf(tree!).join(' | ');

beforeEach(() => {
  forgetReads();
  mockNetwork = 'testnet';
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  for (const mock of [...Object.values(mockYield), ...Object.values(mockBefore), mockSettle]) mock.mockReset();
  mockYield.readYield.mockImplementation(async () => all());
  mockYield.readHowVeilKnows.mockResolvedValue(LABELS);
  mockBefore.readLentBefore.mockResolvedValue({ lent: [], unread: [] });
  mockSettle.mockResolvedValue('not-yet');
  for (const key of deviceStore.keys()) deviceStore.remove(key);
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  jest.restoreAllMocks();
});

describe('what is shown', () => {
  it('nothing before it was read: no figure, no plant, and no button that works', () => {
    mockYield.readYield.mockReturnValue(new Promise(() => {}));
    tree = draw(<Yield />);
    expect(words()).not.toMatch(/\d/);
    expect(byId(tree, 'yield-reading')).toBeTruthy();
    expect(byId(tree, 'put-in')!.props.accessibilityState.disabled).toBe(true);
    expect(byId(tree, 'take-out')!.props.accessibilityState.disabled).toBe(true);
  });

  it('what is mine, the three rates, and what Veil knows with a warning at a price far from the guard’s', async () => {
    await show();
    expect(words()).toContain('Yours, lent out | 4.00');
    expect(words()).toContain('TestnetV2 | 30.42% | a year, estimated | Testnet v2.1 | 18.15% | a year, estimated | DeFindex | 0.00%');
    for (const name of ['Lent out now: 92.61%', 'Free to take out: 500.00 USDC', 'Who can change it: One key', 'Price against the guard: +248.87%', 'Checked by: Code4rena, Certora', 'Its code: Not read'])
      expect(tree!.root.findAll((n) => n.props.accessibilityLabel === name).length).toBeGreaterThan(0);
    await does('fact-oracle');
    expect(words()).toContain("Oracle 248.87% above Veil's guard, in full.");
    expect(words()).toContain('Ran | Copy | stellar contract invoke');
    expect(words()).toContain('"4200000"');
  });

  it('a place that did not answer is named, never counted as empty, and can still be taken out of', async () => {
    mockYield.readYield.mockResolvedValue(all({ places: [place('B', 'Testnet v2.1', 0.18, 0n), place('A', 'TestnetV2', null, null)] }));
    await show();
    expect(words()).toContain('TestnetV2 did not answer, so what you have there is not counted.');
    expect(words()).toContain('Not read');
    await does('take-out');
    expect(words()).toContain('Veil reads it again first, and sends nothing if there is none.');
  });

  it('nothing lent: 0.00, and nothing to take out', async () => {
    mockYield.readYield.mockResolvedValue(all({ places: [place('A', 'TestnetV2', 0.3, 0n)] }));
    await show(SMALL);
    expect(words()).toContain('0.00');
    expect(byId(tree!, 'take-out')!.props.accessibilityState.disabled).toBe(true);
    expect(byId(tree!, 'put-in')!.props.accessibilityState.disabled).toBe(false);
  });

  it('no place answered: said once, with another try, without a time, and nothing goes in', async () => {
    mockYield.readYield.mockResolvedValueOnce(all({ places: [place('A', 'TestnetV2', null, null), place('B', 'Testnet v2.1', null, null)] }));
    await show(SMALL);
    expect(words()).toContain('nothing is known about these places');
    expect(words()).not.toMatch(/Read from Stellar at|did not answer, so what you have|\| Not read \|/);
    expect(byId(tree!, 'put-in')!.props.accessibilityState.disabled).toBe(true);
    await does('yield-silent-again');
    expect(words()).toContain('Yours, lent out | 4.00');
  });

  it('not read at all: the sentence, and another try', async () => {
    mockYield.readYield.mockRejectedValueOnce(new Error('Network request failed'));
    await show();
    expect(words()).toContain('Stellar did not answer just now.');
    await does('yield-trouble-again');
    expect(words()).toContain('4.00');
  });
});

describe('putting in', () => {
  const type = (text: string) => [...text].forEach((key) => press(tree!, `key-${key}`));

  it('says what it earns in a year, asks once, and says that it is lent out', async () => {
    mockYield.putIn.mockImplementation(async (_q, told) => {
      told({ is: 'passkey' });
      return { is: 'sent', network: 'testnet', hash: HASH, link: 'https://x', value: { hash: HASH, amount: 4n * U, invested: null } };
    });
    await show();
    await does('put-in');
    expect(byId(tree!, 'put')!.props.accessibilityState.disabled).toBe(true);
    type('4');
    expect(words()).toContain('In a year, estimated | +1.22 USDC');
    await does('put');
    expect(mockYield.putIn.mock.calls[0][0]).toMatchObject({ account: ACCOUNT, network: 'testnet', amount: 4n * U, place: { id: 'A' } });
    expect(words()).toContain('4.00 USDC is lent out.');
    expect(byId(tree!, 'ledger-link')).toBeTruthy();
    expect(mockYield.readYield).toHaveBeenCalledTimes(2);
  });

  it('more than there is: the reason, and no button', async () => {
    await show();
    await does('put-in');
    type('11');
    expect(words()).toContain('Your spending account holds 10 USDC (Blend test).');
    expect(byId(tree!, 'put')!.props.accessibilityState.disabled).toBe(true);
  });

  it('with no test dollars yet, they come first', async () => {
    mockYield.readYield.mockResolvedValue(all({ funds: { canHold: false, usdc: 0n, xlm: 100n * U } }));
    mockYield.quoteTestMoney.mockResolvedValue({ usdc: 12n * U, least: 11n * U });
    mockYield.getTestMoney.mockResolvedValue({ is: 'cancelled', message: '' });
    await show();
    await does('put-in');
    expect(words()).toContain('It is not the test USDC in your wallet');
    expect(words()).toContain('You get at least | 11.00 USDC');
    await does('get-test');
    expect(mockYield.getTestMoney.mock.calls[0][1]).toEqual({ xlm: 50n * U, least: 11n * U });
    // Cancelled is not an error: the button is back.
    expect(words()).toContain('Get it with your passkey');
  });

  it('that is not confirmed holds up everything else until the network answers', async () => {
    mockYield.putIn.mockResolvedValue({ is: 'unknown', network: 'testnet', hash: HASH, link: 'https://x', until: 1_900_000_000, message: 'It may still go through.' });
    await show();
    await does('put-in');
    type('4');
    await does('put');
    expect(words()).toContain('Putting 4.00 USDC into TestnetV2. It was sent, and it may still go through.');
    expect(byId(tree!, 'put-in')!.props.accessibilityState.disabled).toBe(true);
    expect(byId(tree!, 'take-out')!.props.accessibilityState.disabled).toBe(true);
    // Closed and opened again, it is still there; and it goes when it is known.
    act(() => tree!.unmount());
    mockSettle.mockResolvedValue('did-not');
    await show();
    expect(words()).toContain('it did not go through. Nothing moved.');
  });
});

describe('taking out', () => {
  const back = { is: 'sent', network: 'testnet', hash: HASH, link: 'https://x', value: { hash: HASH, amount: 4n * U } };

  it('shows how much, from where and to where, and says when it is back', async () => {
    mockYield.takeOut.mockResolvedValue(back);
    await show();
    await does('take-out');
    expect(words()).toContain('It comes from | TestnetV2');
    expect(words()).toContain('It goes to | Your spending account');
    await does('out');
    expect(mockYield.takeOut.mock.calls[0].slice(0, 2)).toEqual([{ network: 'testnet', account: ACCOUNT }, { kind: 'pool', id: 'A', asset: 'USDC' }]);
    expect(words()).toContain('4.00 USDC is back, ready to use.');
  });

  it('stays open with real money, where putting in is closed', async () => {
    mockNetwork = 'mainnet';
    mockYield.readYield.mockResolvedValue(all({ places: [place('A', 'Fixed V2', 0.05, 4n * U, { closed: 'Veil no longer puts money into Fixed V2.' })] }));
    mockYield.readFee.mockResolvedValue(626_000n);
    mockYield.takeOut.mockResolvedValue(back);
    await show();
    expect(byId(tree!, 'put-in')).toBeUndefined();
    expect(words()).toContain('Real money cannot be lent here yet, only taken out.');
    expect(words()).not.toContain('Test money');
    await does('take-out');
    expect(words()).toContain('Network fee | up to 0.0626 XLM');
    expect(byId(tree!, 'to-move')).toBeUndefined();
    await does('out');
    expect(mockYield.takeOut).toHaveBeenCalledTimes(1);
  });

  it('XLM that the old Earn tab lent is shown, and comes out', async () => {
    mockNetwork = 'mainnet';
    const one = { network: 'mainnet', account: ACCOUNT, pool: 'F', poolName: 'Fixed V2', asset: 'XLM', code: 'XLM', held: 31n * U, now: 31n * U };
    mockYield.readYield.mockResolvedValue(all({ places: [place('A', 'Fixed v2.1', 0.05, 0n, { closed: 'Closed.' })] }));
    mockBefore.readLentBefore.mockResolvedValue({ lent: [one], unread: [] });
    mockBefore.takeOutLentBefore.mockResolvedValue({ ...back, value: { amount: 31n * U, left: 0n } });
    await show();
    expect(words()).toContain('XLM in Fixed V2 | Lent before, take it out here | 31.00');
    await does('lent-before');
    await does('out');
    expect(mockBefore.takeOutLentBefore.mock.calls[0][0]).toBe(one);
    expect(words()).toContain('31.00 XLM is back, ready to use.');
  });

  it('a pool that did not answer about XLM is named too', async () => {
    mockNetwork = 'mainnet';
    mockYield.readYield.mockResolvedValue(all({ places: [place('A', 'Fixed v2.1', 0.05, 0n)] }));
    mockBefore.readLentBefore.mockResolvedValue({ lent: [], unread: ['Fixed V2'] });
    await show();
    expect(words()).toContain('Fixed V2 did not answer, so what you have there is not counted.');
  });
});

describe('moving', () => {
  it('goes to the place chosen, with one press', async () => {
    mockYield.move.mockResolvedValue({ is: 'sent', network: 'testnet', hash: HASH, link: 'https://x', value: {} });
    await show();
    await does('take-out');
    await does('to-move');
    await does('Testnet v2.1. 18.15%');
    await does('move-it');
    expect(mockYield.move.mock.calls[0].slice(1, 3).map(({ id }: { id: string }) => id)).toEqual(['A', 'B']);
    expect(words()).toContain('Your USDC is in Testnet v2.1 now.');
  });

  it('that stopped half way comes first, and is finished or left', async () => {
    const half = { fromName: 'TestnetV2', to: { kind: 'pool', id: 'B', asset: 'USDC' }, toName: 'Testnet v2.1', amount: 4n * U, withdrawHash: HASH, first: null, error: '', sent: null };
    mockYield.readYield.mockResolvedValue(all({ half }));
    mockYield.leaveMove.mockReturnValue(true);
    await show();
    expect(words()).toContain('4.00 USDC came out of TestnetV2 and is in your spending account. It did not go into Testnet v2.1.');
    expect(byId(tree!, 'put-in')!.props.accessibilityState.disabled).toBe(true);
    await does('leave');
    expect(mockYield.leaveMove).toHaveBeenCalledWith({ network: 'testnet', account: ACCOUNT }, false);
  });

  it('that is not known is asked about, and can be put away only when the network cannot say', async () => {
    const half = { fromName: 'TestnetV2', to: { kind: 'pool', id: 'B', asset: 'USDC' }, toName: 'Testnet v2.1', amount: 4n * U, withdrawHash: HASH, first: null, error: '', sent: { hash: HASH, validUntil: 1 } };
    mockYield.readYield.mockResolvedValue(all({ half }));
    mockYield.lookUpMove.mockResolvedValue({ which: 'second', outcome: 'unknown', was: half });
    mockYield.leaveMove.mockReturnValue(true);
    await show();
    expect(words()).toContain('The network cannot say whether the second transaction went through.');
    expect(byId(tree!, 'finish')).toBeUndefined();
    await does('looked');
    expect(mockYield.leaveMove).toHaveBeenCalledWith({ network: 'testnet', account: ACCOUNT }, true);
  });
});
