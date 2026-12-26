import { act, byId, byLabel, draw, PHONE, press, SMALL, wordsOf } from '../testing';

import { createRef } from 'react';
import { AccessibilityInfo, BackHandler } from 'react-native';
import { makeMutable } from 'react-native-reanimated';

import { Deck, Head, Screen, stripsAt, useDeckLink, useOpened, useStay, Words, type DeckEntry, type DeckHandle } from '..';
import { rules } from '../deck/Deck';

let mockParams: Record<string, string | undefined> = {};
const mockSetParams = jest.fn();
let mockInFront = true;
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { back: jest.fn(), canGoBack: () => true, replace: jest.fn(), setParams: (p: object) => mockSetParams(p) };
  return {
    useRouter: () => router,
    useFocusEffect: (effect: () => void) => useEffect(() => (mockInFront ? effect() : undefined), [effect]),
    useLocalSearchParams: () => mockParams,
  };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
// Every movement ends at once: what is tested here is where a card ends, not how.
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));

/** Android's back button. True: the app took it. */
let backs: (() => boolean)[] = [];
const back = () => {
  let taken = false;
  act(() => {
    taken = [...backs].reverse().some((f) => f());
  });
  return taken;
};
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => new Promise((ok) => setTimeout(ok, 20)));
};

beforeEach(() => {
  mockParams = {};
  mockInFront = true;
  mockSetParams.mockClear();
  backs = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation(((_: string, f: () => boolean) => {
    backs.push(f);
    return { remove: () => (backs = backs.filter((g) => g !== f)) };
  }) as never);
});

function Tool({ name, busy = false }: { name: string; busy?: boolean }) {
  useStay(busy);
  return (
    <Screen head={<Head title={name} />}>
      <Words>{`Inside ${name}, ${useOpened() ? 'arrived' : 'on its way'}`}</Words>
    </Screen>
  );
}
const cards = (busy = false): DeckEntry[] => [
  { id: 'perps', name: 'Perps', on: 'gold', edge: true, line: 'Gain or lose as a price moves', fact: 'Up to 10x', screen: () => <Tool name="Perps" /> },
  { id: 'yield', name: 'Yield', on: 'teal', line: 'Lend dollars, earn interest', fact: '4.00 USDC lent out', screen: () => <Tool name="Yield" busy={busy} /> },
  { id: 'pools', name: 'Pools', on: 'ink', line: 'Earn a share of each swap’s fee', screen: () => <Tool name="Pools" /> },
];
const YIELD = 'Yield. Lend dollars, earn interest. 4.00 USDC lent out.';

describe('what a finger decides', () => {
  it('a quick finger decides by itself', () => {
    expect(rules.opens(0.05, 0.6, false)).toBe(true);
    expect(rules.opens(0.95, -0.6, true)).toBe(false);
  });
  it('a slow pull that stops falls back, and so does an open card let go early', () => {
    expect(rules.opens(0.2, 0, false)).toBe(false);
    expect(rules.opens(0.3, 0, false)).toBe(true);
    expect(rules.opens(0.8, 0, true)).toBe(true);
    expect(rules.opens(0.7, 0, true)).toBe(false);
  });
  it('the rest of the way takes less time, never less than 45%', () => {
    expect(rules.time(440, 1)).toBe(440);
    expect(rules.time(440, -0.25)).toBe(220);
    expect(rules.time(440, 0.01)).toBeCloseTo(198);
  });
});

describe('the strips', () => {
  it('fill the room between the top and the bar: 93 each, 63 on the hardest phone', () => {
    const top = 48 + 66 + 148 + 14 + 84;
    expect(stripsAt({ height: 915, top, floor: 68 + 24, count: 5 }).strip).toBe(93);
    expect(stripsAt({ height: 740, top: 36 + 66 + 140 + 12 + 56, floor: 68 + 48, count: 5 }).strip).toBe(63);
  });
  it.each([PHONE, SMALL])('are one button each for TalkBack, with the name, what it does and what is yours', (phone) => {
    const tree = draw(<Deck cards={cards()} top={360} />, phone);
    expect(byLabel(tree, YIELD)).toBeDefined();
    expect(byLabel(tree, 'Pools. Earn a share of each swap’s fee.')).toBeDefined();
    // No screen is made before it is asked for.
    expect(wordsOf(tree).filter((w) => w.startsWith('Inside'))).toEqual([]);
  });
});

describe('a card', () => {
  const open = (tree: ReturnType<typeof draw>, label = YIELD) => act(() => byLabel(tree, label)!.props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } }));

  it('answer a finger that explores with TalkBack, on their words too', () => {
    const tree = draw(<Deck cards={cards()} top={431} floor={92} />, PHONE);
    const strip = tree.root.findAll((node) => node.props.testID === 'strip-yield')[0];
    // Over a child that takes no finger, Android's strip keeps quiet.
    const inside = tree.root.findAll((node: any) => node.props.pointerEvents === 'none' && node.findAll((below: any) => below.props.children === 'Lend dollars, earn interest').length > 0);
    expect(inside).toEqual([]);
    expect(strip.props.focusable).toBe(true);
    act(() => tree.unmount());
  });

  it('opens into its screen, hides the deck, and falls back with Android’s back', async () => {
    const onOpen = jest.fn();
    const onClosed = jest.fn();
    const k = makeMutable(0);
    const tree = draw(<Deck cards={cards()} top={360} onOpen={onOpen} onClosed={onClosed} progress={k}><Words>Behind</Words></Deck>);
    expect(back()).toBe(false);
    open(tree);
    await settle();
    expect(onOpen).toHaveBeenCalledWith('yield');
    expect(k.value).toBe(1);
    expect(wordsOf(tree)).toContain('Inside Yield, arrived');
    expect(byId(tree, 'card-perps')!.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(byId(tree, 'strip-yield')!.props.pointerEvents).toBe('none');

    expect(back()).toBe(true);
    await settle();
    expect(onClosed).toHaveBeenCalledWith('yield');
    expect(k.value).toBe(0);
    expect(wordsOf(tree).some((w) => w.startsWith('Inside'))).toBe(false);
    expect(byId(tree, 'card-perps')!.props.importantForAccessibility).toBe('auto');
    // The next one is for the screen itself.
    expect(back()).toBe(false);
  });
  it('hands TalkBack back to its strip once that can be reached again', async () => {
    const say = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
    const ref = createRef<DeckHandle>();
    const tree = draw(<Deck ref={ref} cards={cards()} top={431} floor={92} />, PHONE);
    act(() => ref.current!.open('yield'));
    await settle();
    say.mockClear();
    back();
    await settle();
    await act(async () => new Promise((ok) => setTimeout(ok, 200)));
    expect(byLabel(tree, YIELD)).toBeDefined();
    expect(say.mock.calls.map(([, what]) => what)).toEqual(['focus']);
    say.mockRestore();
    act(() => tree.unmount());
  });

  it('closes with the way back at the top', async () => {
    const tree = draw(<Deck cards={cards()} top={360} />);
    open(tree);
    await settle();
    press(tree, 'Back');
    await settle();
    expect(wordsOf(tree).some((w) => w.startsWith('Inside'))).toBe(false);
  });
  it('leaves back alone while another screen is in front', async () => {
    mockInFront = false;
    draw(<Deck cards={cards()} top={360} />);
    expect(backs).toHaveLength(0);
  });
  it('stays alive under the deck while it is sending something', async () => {
    const tree = draw(<Deck cards={cards(true)} top={360} />);
    open(tree);
    await settle();
    back();
    await settle();
    expect(wordsOf(tree)).toContain('Inside Yield, on its way');
  });
});

describe('a link to a card', () => {
  function Home() {
    const deck = createRef<DeckHandle>();
    return <Linked deck={deck} />;
  }
  function Linked({ deck }: { deck: { current: DeckHandle | null } }) {
    useDeckLink(deck);
    return <Deck ref={deck} cards={cards()} top={360} />;
  }
  it('opens it, and is used up', async () => {
    mockParams = { tool: 'pools' };
    const tree = draw(<Home />);
    await settle();
    expect(wordsOf(tree)).toContain('Inside Pools, arrived');
    expect(mockSetParams).toHaveBeenCalledWith({ tool: undefined });
  });
  it('takes the place of another card that is open', async () => {
    mockParams = { tool: 'yield' };
    const tree = draw(<Home />);
    await settle();
    mockParams = { tool: 'pools' };
    tree.again(<Home />);
    await settle();
    expect(wordsOf(tree)).toContain('Inside Pools, arrived');
    expect(wordsOf(tree).some((w) => w.startsWith('Inside Yield'))).toBe(false);
    back();
    await settle();
    expect(wordsOf(tree).some((w) => w.startsWith('Inside'))).toBe(false);
  });
  it('to a card that is not there leaves the deck as it is', async () => {
    mockParams = { tool: 'stocks' };
    const tree = draw(<Home />);
    await settle();
    expect(wordsOf(tree).some((w) => w.startsWith('Inside'))).toBe(false);
  });
});
