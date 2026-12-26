import { act, byId, byLabel, draw, press, wordsOf } from '../testing';

import { AccessibilityInfo } from 'react-native';

import { Stack, stackAt, Words, type StackEntry } from '..';

let mockCalm = true;
jest.mock('expo-router', () => ({ useRouter: () => ({}), useFocusEffect: () => undefined, useLocalSearchParams: () => ({}) }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined), impactAsync: jest.fn(async () => undefined), ImpactFeedbackStyle: { Light: 'light' } }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 } }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => mockCalm }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));

const person = (name: string, paid = false): StackEntry => ({
  id: name,
  name,
  on: paid ? 'teal' : 'sand',
  words: paid ? 'Paid 5 XLM' : 'Waiting for 5 XLM',
  news: `${name} paid 5 XLM.`,
  content: <Words>{paid ? `${name} has paid` : `Code of ${name}`}</Words>,
});

describe('where the strips stand', () => {
  const four = { count: 4, strip: 72, free: 727, need: 412, inset: 24, threeButtons: false };
  it('the open card takes what the strips leave', () => {
    expect(stackAt({ ...four, open: 3 })).toMatchObject({ long: false, height: 727, ys: [0, 72, 144, 216], room: 727 - 24 - 288 });
    // Chidi open: Ada stands at the foot, over the line.
    expect(stackAt({ ...four, open: 2 }).ys).toEqual([0, 72, 144, 727 - 24 - 72]);
  });
  it('with nine people the open card keeps its room and the stack scrolls, never under three buttons', () => {
    const nine = stackAt({ count: 9, open: 8, strip: 62, free: 727, need: 412, inset: 48, threeButtons: true });
    expect(nine).toMatchObject({ long: true, height: 9 * 62 + 412, room: 412, below: 48 });
  });
});

describe('the stack', () => {
  const stack = (people: StackEntry[], open: string, onOpen = jest.fn()) => <Stack people={people} open={open} onOpen={onOpen} />;
  const measured = (el: ReturnType<typeof stack>) => {
    const tree = draw(el);
    act(() => byId(tree, 'stack')!.props.onLayout({ nativeEvent: { layout: { height: 727 } } }));
    return tree;
  };
  it('shows one person open, and opens another', () => {
    const onOpen = jest.fn();
    const people = [person('Kemi', true), person('Ada')];
    const tree = measured(stack(people, 'Ada', onOpen));
    expect(wordsOf(tree)).toEqual(['Kemi', 'Paid 5 XLM', 'Code of Ada', 'Ada', 'Waiting for 5 XLM']);
    expect(byLabel(tree, 'Ada, Waiting for 5 XLM')!.props.accessibilityState).toMatchObject({ expanded: true });
    press(tree, 'person-Kemi-strip');
    expect(onOpen).toHaveBeenCalledWith('Kemi');
    tree.again(stack(people, 'Kemi', onOpen));
    expect(wordsOf(tree)).toContain('Kemi has paid');
    expect(wordsOf(tree)).not.toContain('Code of Ada');
  });
  it.each([true, false])('says who paid, and shows it (reduced motion: %s)', async (calm) => {
    mockCalm = calm;
    const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const tree = measured(stack([person('Ada')], 'Ada'));
    tree.again(stack([person('Ada', true)], 'Ada'));
    expect(said).toHaveBeenCalledWith('Ada paid 5 XLM.');
    // While the colour rises, the card still says what it said.
    expect(wordsOf(tree)).toContain(calm ? 'Ada has paid' : 'Code of Ada');
    await act(async () => new Promise((ok) => setTimeout(ok, 700)));
    expect(wordsOf(tree)).toContain('Ada has paid');
  });
});
