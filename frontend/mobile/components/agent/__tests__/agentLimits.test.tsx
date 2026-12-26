import { act, byId, byLabel, draw, press, SMALL, wordsOf, type Tree } from '../../kit/testing';

import type { Visit, VisitNow } from '../../../services/agent';
import { AgentLimits } from '../AgentLimits';
import { rowsOf } from '../parts';
import { forgetVisit, getKept, keep } from '../visit';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ back: jest.fn(), canGoBack: () => true, replace: jest.fn(), setParams: jest.fn() }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    useLocalSearchParams: () => ({}),
  };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));

const mockService = {
  agentClosed: jest.fn(),
  isStillMine: jest.fn(),
  startVisit: jest.fn(),
  giveKey: jest.fn(),
  takeKey: jest.fn(),
  changeLimit: jest.fn(),
  changeList: jest.fn(),
  agentBuy: jest.fn(),
  agentPay: jest.fn(),
  agentAddsShop: jest.fn(),
  readVisit: jest.fn(),
  assistantIsReady: jest.fn(),
  ask: jest.fn(),
};
jest.mock('../../../services/agent', () => {
  const real = jest.requireActual('../../../services/agent');
  const through = Object.fromEntries(['agentClosed', 'isStillMine', 'startVisit', 'giveKey', 'takeKey', 'changeLimit', 'changeList', 'agentBuy', 'agentPay', 'agentAddsShop', 'readVisit', 'assistantIsReady', 'ask'].map((name) => [name, (...args: unknown[]) => (mockService as Record<string, jest.Mock>)[name](...args)]));
  return { ...real, ...through };
});

const CAFE = 'GCAFE';
const BOOK = 'GBOOK';
const MARKET = 'GMARKET';
const empty = { session: {}, wallet: 'CWALLET', shops: [{ name: 'Cafe', address: CAFE }, { name: 'Bookshop', address: BOOK }, { name: 'Market', address: MARKET }], veilPays: true, key: null } as unknown as Visit;
const withKey: Visit = { ...empty, key: { limitXlm: 4, removed: false } };
const seen = (spent: number, more: Partial<VisitNow> = {}): VisitNow => ({
  walletXlm: 20 - spent,
  list: [CAFE, BOOK],
  received: { [CAFE]: spent, [BOOK]: 0, [MARKET]: 0 },
  limits: { limitXlm: 4, spentXlm: spent, leftXlm: 4 - spent, recipients: [CAFE, BOOK] },
  ...more,
});

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
};
let tree: Tree | null = null;
const show = async (phone?: typeof SMALL) => {
  tree = draw(<AgentLimits />, phone);
  await settle();
  return tree;
};
const has = (words: string) => wordsOf(tree!).some((one) => one.includes(words));

beforeEach(() => {
  for (const mock of Object.values(mockService)) mock.mockReset();
  mockService.agentClosed.mockResolvedValue(null);
  mockService.isStillMine.mockResolvedValue(true);
  mockService.readVisit.mockResolvedValue(seen(2));
  mockService.assistantIsReady.mockResolvedValue(true);
  act(() => forgetVisit());
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
});

describe('before there is a test wallet', () => {
  it('says what it is, in three steps, and makes one', async () => {
    mockService.startVisit.mockResolvedValue({ is: 'sent', value: empty });
    await show();
    expect(wordsOf(tree!)).toEqual(expect.arrayContaining(['An agent that pays only the shops you pick', 'Make a test wallet for it', 'Set the limit, give it the key', 'Let it shop']));
    press(tree!, 'agent-make');
    await settle();
    expect(byId(tree!, 'agent-give')).toBeTruthy();
  });

  it('has the sentence and no button where it cannot be used', async () => {
    mockService.agentClosed.mockResolvedValue('Agent limits need a wallet with a passkey on this phone.');
    await show();
    expect(byId(tree!, 'agent-make-closed')).toBeTruthy();
    expect(byId(tree!, 'agent-make')).toBeUndefined();
  });

  it('shows the server’s own sentence when it will not pay for another wallet', async () => {
    mockService.startVisit.mockImplementation(async (_told: unknown) => {
      const ended = { is: 'refused', message: 'Veil makes five new wallets an hour for one internet address. Try again later.' };
      (_told as (doing: object) => void)(ended);
      return ended;
    });
    await show();
    press(tree!, 'agent-make');
    await settle();
    expect(has('five new wallets an hour')).toBe(true);
    expect(byId(tree!, 'agent-first')).toBeTruthy();
  });
});

describe('giving the key', () => {
  it('gives what was set: the limit, and only the shops that were picked', async () => {
    mockService.giveKey.mockResolvedValue({ is: 'sent', value: withKey });
    mockService.readVisit.mockResolvedValue(seen(0, { list: null, limits: null }));
    act(() => keep({ visit: empty }));
    await show();
    press(tree!, 'More');
    press(tree!, 'pick-Bookshop');
    mockService.readVisit.mockResolvedValue(seen(0));
    press(tree!, 'agent-give-key');
    await settle();
    expect(mockService.giveKey.mock.calls[0][1]).toEqual({ limit: '5', recipients: [CAFE] });
    expect(byId(tree!, 'agent-limits')).toBeTruthy();
  });

  it('wants at least one shop', async () => {
    act(() => keep({ visit: empty }));
    await show();
    press(tree!, 'pick-Cafe');
    press(tree!, 'pick-Bookshop');
    press(tree!, 'agent-give-key');
    await settle();
    expect(has('Pick at least one shop.')).toBe(true);
    expect(mockService.giveKey).not.toHaveBeenCalled();
  });
});

describe('with a key', () => {
  beforeEach(() => act(() => keep({ visit: withKey })));

  it('says what is left, as the contract has it, and which shop is on the list', async () => {
    await show(SMALL);
    expect(byLabel(tree!, '2 of 4 XLM left today')).toBeTruthy();
    expect(tree!.root.findAll((n) => n.props.testID === 'box-spent' && typeof n.type === 'string')).toHaveLength(2);
    expect(byLabel(tree!, 'Cafe. On your list. 1 XLM a time.')).toBeTruthy();
    expect(byLabel(tree!, 'Market. Not on your list.')).toBeTruthy();
    expect(byLabel(tree!, 'Try it at Market')).toBeTruthy();
  });

  it('shows no figure that was not read', async () => {
    mockService.readVisit.mockRejectedValue(new Error('Network request failed'));
    await show();
    expect(byId(tree!, 'agent-left')).toBeUndefined();
    expect(byId(tree!, 'agent-trouble')).toBeTruthy();
    expect(has('OF')).toBe(false);
    expect(byLabel(tree!, 'Market. Not on your list.')).toBeUndefined();
  });

  it('buys, says what it got, and reads again', async () => {
    mockService.agentBuy.mockResolvedValue({ is: 'sent', network: 'testnet', hash: 'ab', link: 'https://stellar.expert/x', value: { item: 'Today’s special: lentil soup.' } });
    await show();
    const before = mockService.readVisit.mock.calls.length;
    mockService.readVisit.mockResolvedValue(seen(3));
    press(tree!, 'shop-Cafe');
    await settle();
    expect(has('Bought from Cafe for 1 XLM: “Today’s special: lentil soup.”')).toBe(true);
    expect(byId(tree!, 'ledger-link')).toBeTruthy();
    expect(mockService.readVisit.mock.calls.length).toBeGreaterThan(before);
    expect(byLabel(tree!, '1 of 4 XLM left today')).toBeTruthy();
  });

  it.each([
    ['not-listed', 'shop-Market', 'Refused by the wallet. Market is not on your list.', 'Error 4203'],
    ['over-limit', 'shop-Cafe', 'Refused by the wallet. Paying Cafe would pass 4 XLM a day.', 'Error 3221'],
  ])('shows a refusal (%s) in the wallet’s words, with its proof', async (refusal, button, words, code) => {
    mockService.agentBuy.mockResolvedValue({ is: 'wallet-refused', refusal, message: '' });
    await show();
    press(tree!, button);
    await settle();
    expect(has(words)).toBe(true);
    press(tree!, 'agent-proof');
    await settle();
    expect(has(code)).toBe(true);
    expect(byLabel(tree!, 'Sent: Nothing')).toBeTruthy();
  });

  it('does not offer another try while nobody knows, and says when it came in', async () => {
    mockService.agentBuy.mockResolvedValue({ is: 'unknown', network: 'testnet', hash: null, link: null, until: null, message: '' });
    await show();
    press(tree!, 'shop-Cafe');
    await settle();
    expect(getKept().unsure).toMatchObject({ shop: 'Cafe', had: 2 });
    expect(byId(tree!, 'shop-Bookshop')!.props.accessibilityState).toMatchObject({ disabled: true });
    mockService.readVisit.mockResolvedValue(seen(3));
    act(() => tree!.unmount());
    await show();
    expect(has('It went through. Cafe got its 1 XLM.')).toBe(true);
    expect(byId(tree!, 'shop-Bookshop')!.props.accessibilityState).toMatchObject({ disabled: false });
  });

  it('pays a shop where Veil does not pay the fees, and has no assistant there', async () => {
    act(() => keep({ visit: { ...withKey, veilPays: false } }));
    mockService.agentPay.mockResolvedValue({ is: 'sent', network: 'testnet', hash: 'ab', link: null, value: undefined });
    await show();
    expect(byId(tree!, 'agent-ask')).toBeUndefined();
    press(tree!, 'Pay at Cafe');
    await settle();
    expect(has('Paid Cafe 1 XLM.')).toBe(true);
  });

  it('changes the limit with one passkey', async () => {
    mockService.changeLimit.mockResolvedValue({ is: 'sent', value: { ...withKey, key: { limitXlm: 5, removed: false } } });
    await show();
    press(tree!, 'agent-change');
    await settle();
    press(tree!, 'agent-set-limit');
    expect(mockService.changeLimit).not.toHaveBeenCalled();
    press(tree!, 'limit-more');
    press(tree!, 'agent-set-limit');
    await settle();
    expect(mockService.changeLimit.mock.calls[0][1]).toBe('5');
    expect(getKept().visit!.key!.limitXlm).toBe(5);
  });

  it('takes the key away, and what the agent tries then is refused', async () => {
    mockService.takeKey.mockResolvedValue({ is: 'sent', value: { ...withKey, key: { limitXlm: 4, removed: true } } });
    mockService.agentBuy.mockResolvedValue({ is: 'wallet-refused', refusal: 'no-key', message: '' });
    await show();
    press(tree!, 'agent-change');
    await settle();
    press(tree!, 'agent-take-key');
    await settle();
    expect(has('You took its key away. You can give it a new one.')).toBe(true);
    expect(has('The key is gone. Anything the agent tries now is refused.')).toBe(true);
    press(tree!, 'agent-without');
    await settle();
    expect(has('Refused by the wallet. The agent has no key any more.')).toBe(true);
  });

  it('puts a shop on the list, never takes the last one off, and refuses the agent’s own try', async () => {
    mockService.changeList.mockResolvedValue({ is: 'sent', value: undefined });
    mockService.agentAddsShop.mockResolvedValue({ is: 'wallet-refused', refusal: 'wrong-key', message: '' });
    await show();
    press(tree!, 'agent-list');
    await settle();
    press(tree!, 'agent-adds');
    await settle();
    expect(has('Only your passkey changes the list.')).toBe(true);
    press(tree!, 'agent-list');
    await settle();
    mockService.readVisit.mockResolvedValue(seen(2, { list: [CAFE] }));
    press(tree!, 'list-Bookshop');
    await settle();
    expect(mockService.changeList.mock.calls[0].slice(1, 3)).toEqual(['remove', BOOK]);
    expect(byId(tree!, 'list-Cafe')!.props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('lets the assistant shop, and shows what the wallet refused', async () => {
    mockService.ask.mockImplementation(async (_visit: unknown, _q: string, heard: { bought: (one: object) => void }) => {
      heard.bought({ shop: 'Cafe', item: 'Soup', hash: 'ab', link: null });
      heard.bought({ shop: 'Market', refusal: 'not-listed', message: '' });
      return { is: 'sent', value: { reply: 'I got you soup. The fruit was refused.' } };
    });
    await show();
    press(tree!, 'agent-ask');
    await settle();
    press(tree!, 'agent-example-1');
    await settle();
    expect(mockService.ask.mock.calls[0][1]).toBe('Buy some fresh fruit');
    expect(has('Bought from Cafe for 1 XLM: “Soup”')).toBe(true);
    expect(has('Refused by the wallet. Market is not on your list.')).toBe(true);
    expect(has('I got you soup.')).toBe(true);
  });

  it('forgets the test wallet of a wallet that is not here any more', async () => {
    mockService.isStillMine.mockResolvedValue(false);
    await show();
    expect(byId(tree!, 'agent-first')).toBeTruthy();
    expect(getKept().visit).toBeNull();
  });
});

it('lays the day’s limit out in rows of equal boxes', () => {
  expect(rowsOf(4)).toEqual([[0, 1, 2, 3]]);
  expect(rowsOf(7)).toEqual([[0, 1, 2, 3], [4, 5, 6, -1]]);
  expect(rowsOf(15).map((row) => row.length)).toEqual([5, 5, 5]);
});
