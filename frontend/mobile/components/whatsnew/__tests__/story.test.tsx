/** What's new as it is seen: what a finger means, the buttons instead of movement, "Try it", and its pictures. */
import { act, byId, byLabel, draw, press, SMALL, wordsOf } from '../../kit/testing';

import { readyCards } from '../../../lib/whatsNew';
import { meant, Story } from '../WhatsNew';

jest.mock('expo-router', () => {
  const router = { push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn(), setParams: jest.fn() };
  return {
    useRouter: () => router,
    usePathname: () => '/dashboard',
    useSegments: () => [],
    useLocalSearchParams: () => ({}),
    useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
  };
});
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined), impactAsync: jest.fn(async () => undefined), ImpactFeedbackStyle: { Light: 'light' } }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'mainnet' }) }));
jest.mock('../../../hooks/useWhatsNew', () => ({ useWhatsNew: () => ({ open: null, close: jest.fn(), tryIt: jest.fn() }) }));
// Only the cards' own names and colours are wanted here, not the five tools behind them.
jest.mock('../../home/tools', () => ({
  TOOLS: ['Perps', 'Yield', 'Other chains', 'Agent limits', 'Pools'].map((name, i) => ({ id: ['perps', 'yield', 'cross-chain', 'agent-limits', 'pools'][i], name, on: 'teal', line: 'x', screen: () => null })),
}));

const cards = readyCards();
const onClose = jest.fn();
const onTry = jest.fn();
const show = (phone?: typeof SMALL) => {
  const tree = draw(<Story cards={cards} animate={false} movesOnByItself={false} onClose={onClose} onTry={onTry} />, phone);
  // The window of the picture gets its size from the layout, which Jest does not do.
  open(tree);
  return tree;
};
const open = (tree: ReturnType<typeof draw>) => {
  for (const id of cards.map((card) => `picture-${card.id}`)) {
    const window = byId(tree, id);
    if (window) act(() => window.props.onLayout({ nativeEvent: { layout: { height: 420 } } }));
  }
};
beforeEach(() => {
  onClose.mockClear();
  onTry.mockClear();
});

it('knows a tap, a tap at the left, a finger that rests, and a pull down', () => {
  const at = { x: 300, dy: 0, ms: 100, width: 412 };
  expect(meant(at)).toBe('next');
  expect(meant({ ...at, x: 60 })).toBe('back');
  expect(meant({ ...at, ms: 900 })).toBe('stay');
  expect(meant({ ...at, dy: 60 })).toBe('stay');
  expect(meant({ ...at, dy: 140, ms: 900 })).toBe('close');
});

it.each([['large', undefined], ['small', SMALL]] as const)('goes through the five cards with buttons on a %s phone, each with its picture', (_name, phone) => {
  const tree = show(phone as typeof SMALL | undefined);
  for (const [i, card] of cards.entries()) {
    expect(wordsOf(tree)).toEqual(expect.arrayContaining([card.title, card.sentence, 'Try it']));
    expect(byId(tree, `picture-${card.id}`)).toBeDefined();
    expect(byId(tree, 'news-touch')).toBeUndefined();
    if (i === cards.length - 1) {
      expect(byLabel(tree, 'Close')).toBeDefined();
      expect(wordsOf(tree)).toContain('Close');
    }
    press(tree, 'news-next');
    open(tree);
  }
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('shows the end of each story when nothing moves: Ada has paid, the wallet has refused', () => {
  const tree = show();
  press(tree, 'news-next');
  open(tree);
  expect(wordsOf(tree)).toContain('10x');
  press(tree, 'news-next');
  press(tree, 'news-next');
  open(tree);
  press(tree, 'news-next');
  open(tree);
  expect(wordsOf(tree)).toContain('Refused by the wallet. Market is not on your list.');
});

it('opens the real thing', () => {
  const tree = show();
  press(tree, 'news-next');
  press(tree, 'news-try');
  expect(onTry).toHaveBeenCalledWith(cards[1]);
});

it('says every example is test money, also when somebody uses real money', () => {
  const tree = show();
  expect(wordsOf(tree)).toContain('Test money, no value');
});
