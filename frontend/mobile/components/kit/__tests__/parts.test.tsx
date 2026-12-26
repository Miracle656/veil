import { act, byId, byLabel, draw, press, PHONE, SMALL, wordsOf } from '../testing';

import { AccessibilityInfo } from 'react-native';

import { antonWidth } from '../../../theme/type';
import { GROUNDS, PAGE } from '../../../theme/grounds';
import { ActionButton, Address, Block, Button, Code, Field, Figure, Head, Keypad, Line, Pill, Row, Screen, Sheet, Switch, Tag, Trouble, Words, fitAnton, groups, sayBriefly, short, typed } from '..';
import { columnsFor } from '../Address';

const mockBack = jest.fn();
let mockNetwork = 'testnet';
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ back: mockBack, canGoBack: () => true, replace: jest.fn(), setParams: jest.fn() }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    useLocalSearchParams: () => ({}),
  };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));

beforeEach(() => {
  mockBack.mockClear();
  mockNetwork = 'testnet';
});

describe('colours', () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const over = (colour: string, bg: string) => {
    const rgba = colour.match(/[\d.]+/g)!.map(Number);
    if (colour.startsWith('#')) return colour;
    const under = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16));
    return `#${under.map((u, i) => Math.round(rgba[i] * rgba[3] + u * (1 - rgba[3])).toString(16).padStart(2, '0')).join('')}`;
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [light(a), light(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  it.each(Object.values({ ...GROUNDS, page: PAGE.dark, day: PAGE.light }))('can be read on $name', (ground) => {
    expect(contrast(ground.text, ground.bg)).toBeGreaterThan(4.5);
    expect(contrast(over(ground.muted, ground.bg), ground.bg)).toBeGreaterThan(4.5);
    expect(contrast(ground.onButton, ground.button)).toBeGreaterThan(4.5);
    expect(contrast(ground.onThumb, ground.thumb)).toBeGreaterThan(4.5);
  });
});

describe('Figure', () => {
  it('knows how wide Anton is', () => {
    expect(antonWidth('0')).toBeCloseTo(0.494);
    expect(antonWidth('9,985')).toBeCloseTo(4 * 0.494 + 0.236);
  });
  it('keeps its size where it fits, and gets smaller only to fit', () => {
    expect(fitAnton('9,985', 120, 372)).toBe(120);
    const size = fitAnton('1,234,567', 120, 372);
    expect(size).toBeLessThan(120);
    expect(antonWidth('1,234,567') * size).toBeLessThanOrEqual(372);
    // And no smaller than it must.
    expect(antonWidth('1,234,567') * size).toBeGreaterThan(355);
  });
  it('leaves room for the unit, on the narrowest phone too', () => {
    const tree = draw(<Figure size={120} unit="XLM">1,234,567.89</Figure>, SMALL);
    const [figure, unit] = tree.root.findAll((n) => n.type === 'Text');
    const size = Object.assign({}, ...figure.props.style).fontSize;
    expect(antonWidth('1,234,567.89') * size + Object.assign({}, ...unit.props.style).marginLeft + 3 * 14).toBeLessThanOrEqual(320);
    expect(byLabel(tree, '1,234,567.89 XLM')).toBeDefined();
  });
});

describe('words', () => {
  it('grow with the phone up to 1.3, and Anton stays as it is', () => {
    const tree = draw(<><Words>Body</Words><Words as="title">Yield</Words></>);
    const [body, title] = tree.root.findAll((n) => n.type === 'Text');
    expect(body.props.maxFontSizeMultiplier).toBe(1.3);
    expect(title.props.maxFontSizeMultiplier).toBe(1);
    expect(title.props.accessibilityRole).toBe('header');
  });
  it('says Test money on the test network, and nothing with real money', () => {
    expect(wordsOf(draw(<Tag />))).toEqual(['Test money']);
    mockNetwork = 'mainnet';
    expect(wordsOf(draw(<Tag />))).toEqual([]);
  });
});

describe('Screen', () => {
  const style = (node: { props: Record<string, any> }) => Object.assign({}, ...[node.props.style].flat(9).filter(Boolean));
  const screen = <Screen testID="s" head={<Head title="Yield" />} footOn="sand" foot={<Button label="Put in" />}><Block><Words>Inside</Words></Block></Screen>;

  it('is solid from the clock down: the body begins under the head, never behind it', () => {
    const tree = draw(screen);
    const parts = (byId(tree, 's')!.children as any[]).filter((c) => typeof c !== 'string');
    expect(wordsOf(tree)).toEqual(['Yield', 'Test money', 'Inside', 'Put in']);
    // The head is laid out before the body, with the height of the status bar over it.
    const top = parts.map((p) => p).find((p) => p.props?.style && JSON.stringify(p.props.style).includes('paddingTop'));
    expect(style(top as never).paddingTop).toBe(48);
  });
  it('keeps the foot over the three buttons', () => {
    const foot = draw(screen, SMALL).root.findAll((n) => typeof n.type === 'string' && JSON.stringify(n.props.style ?? '').includes('"paddingBottom":64'));
    expect(foot.length).toBeGreaterThan(0);
  });
  it('goes back', () => {
    press(draw(screen), 'Back');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
  it('says a word in passing, and takes it away', () => {
    jest.useFakeTimers();
    const tree = draw(screen);
    act(() => sayBriefly('Your address is copied.'));
    expect(wordsOf(tree)).toContain('Your address is copied.');
    act(() => jest.advanceTimersByTime(2700));
    expect(wordsOf(tree)).not.toContain('Your address is copied.');
    jest.useRealTimers();
  });
});

describe('ActionButton', () => {
  const show = (doing: Parameters<typeof ActionButton>[0]['doing'], more = {}) => draw(<ActionButton label="Put in" onPress={onPress} doing={doing} testID="act" {...more} />);
  const onPress = jest.fn();
  beforeEach(() => onPress.mockClear());

  it.each([
    ['checking', 'Checking'],
    ['passkey', 'Waiting for your passkey'],
    ['sending', 'Sending'],
  ])('%s: says so, and takes no second press', (is, says) => {
    const spoken = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const tree = show({ is });
    expect(wordsOf(tree)).toEqual([says]);
    expect(spoken).toHaveBeenCalledWith(says);
    press(tree, 'act');
    expect(onPress).not.toHaveBeenCalled();
  });
  it('unknown is not refused: the sentence, the link, and no second try', () => {
    const tree = show({ is: 'unknown', message: 'It may still have gone through.', link: 'https://stellar.expert/x' });
    expect(wordsOf(tree)).toEqual(['It may still have gone through.', 'See it on Stellar’s ledger', 'Not known yet']);
    press(tree, 'act');
    expect(onPress).not.toHaveBeenCalled();
  });
  it('refused: the sentence, and the button is there again', () => {
    const tree = show({ is: 'refused', message: 'Not enough USDC.' });
    expect(wordsOf(tree)).toEqual(['Not enough USDC.', 'Put in']);
    press(tree, 'act');
    expect(onPress).toHaveBeenCalledTimes(1);
  });
  it('cancelled is not an error', () => {
    expect(wordsOf(show({ is: 'cancelled', message: 'You closed it.' }))).toEqual(['Put in']);
  });
  it('closed: the sentence instead of the button', () => {
    const tree = show(null, { closed: 'Not open on real money yet.' });
    expect(wordsOf(tree)).toEqual(['Not open on real money yet.']);
  });
  it('why: the sentence, and the button cannot be pressed', () => {
    const tree = show(null, { why: 'There is no price now.' });
    expect(wordsOf(tree)).toEqual(['There is no price now.', 'Put in']);
    press(tree, 'act');
    expect(onPress).not.toHaveBeenCalled();
  });
  it('sent: the next thing to do', () => {
    const done = jest.fn();
    press(show({ is: 'sent' }, { sent: { label: 'Done', onPress: done } }), 'act');
    expect(done).toHaveBeenCalledTimes(1);
  });
});

describe('small parts', () => {
  it('a pill says what is chosen and changes with a press', () => {
    const chosen = jest.fn();
    const tree = draw(<Pill options={['Long', 'Short'] as const} value="Long" onChange={chosen} testID="side" />);
    expect(byLabel(tree, 'Long')!.props.accessibilityState).toMatchObject({ selected: true });
    press(tree, 'side-Long');
    expect(chosen).not.toHaveBeenCalled();
    press(tree, 'side-Short');
    expect(chosen).toHaveBeenCalledWith('Short');
  });
  it('the thumb of a pill comes when every word has its place, and then at its full width', () => {
    const tree = draw(<Pill options={['Long', 'Short'] as const} value="Long" onChange={jest.fn()} testID="side" />);
    const words = tree.root.findAll((node: { type: unknown; props: Record<string, unknown> }) => node.type === 'View' && typeof node.props.onLayout === 'function');
    act(() => (words[0].props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 4, width: 70 } } }));
    expect(byId(tree, 'pill-thumb')).toBeUndefined();
    act(() => (words[1].props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 74, width: 70 } } }));
    expect(JSON.stringify(byId(tree, 'pill-thumb')!.props.style)).toContain('"width":70');
  });
  it('a switch turns', () => {
    const turned = jest.fn();
    press(draw(<Switch label="Lock" value={false} onChange={turned} />), 'Lock');
    expect(turned).toHaveBeenCalledWith(true);
  });
  it('a keypad types an amount', () => {
    expect(['1', '2', '.', '5', '.', 'delete'].reduce((a, k) => typed(a, k as never), '')).toBe('12.');
    expect(typed('', '.')).toBe('0.');
    expect(typed('0', '7')).toBe('7');
    expect(typed('0.1234567', '8')).toBe('0.1234567');
    const change = jest.fn();
    press(draw(<Keypad value="2" onChange={change} />), 'Delete');
    expect(change).toHaveBeenCalledWith('');
  });
  it('a keypad keeps every digit of somebody who types faster than the screen draws', () => {
    const change = jest.fn();
    const tree = draw(<Keypad value="" onChange={change} />);
    for (const key of ['2', '5', '0']) press(tree, key);
    expect(change).toHaveBeenLastCalledWith('250');
  });
  it('a row is one stop for TalkBack', () => {
    const tree = draw(<Row name="Kemi paid you" detail="Her own deposit address" sum="+5" unit="XLM" onPress={jest.fn()} />);
    expect(byLabel(tree, 'Kemi paid you. Her own deposit address. +5 XLM')).toBeDefined();
    expect(byLabel(draw(<Line name="Network fee" value="0.00001 XLM" />), 'Network fee: 0.00001 XLM')).toBeDefined();
  });
  it('a field says what is wrong with what was typed', () => {
    const change = jest.fn();
    const tree = draw(<Field label="Who is it for?" value="Ada" onChange={change} trouble="You have an Ada already." testID="who" />);
    expect(wordsOf(tree)).toEqual(['You have an Ada already.']);
    expect(byLabel(tree, 'Who is it for? You have an Ada already.')).toBeDefined();
    act(() => byId(tree, 'who')!.props.onChangeText('Ada B'));
    expect(change).toHaveBeenCalledWith('Ada B');
  });
  it('a reading that failed can be tried again', () => {
    const again = jest.fn();
    press(draw(<Trouble again={again}>Stellar did not answer.</Trouble>), 'Try again');
    expect(again).toHaveBeenCalled();
  });
  it('a sheet ends above three buttons, and under the line it goes to the edge', () => {
    const one = <Sheet visible onClose={jest.fn()} title="Put in"><Words>All of it</Words></Sheet>;
    expect(byId(draw(one, SMALL), 'sheet-floor')!.props.style).toEqual({ height: 48 });
    expect(byId(draw(one), 'sheet-floor')).toBeUndefined();
  });

  it('a sheet starts at its title, closes with a tap outside, and not while something is sent', () => {
    const close = jest.fn();
    const sheet = (held: boolean) => <Sheet visible held={held} onClose={close} title="Take out"><Words>All of it</Words></Sheet>;
    const tree = draw(sheet(true));
    expect(wordsOf(tree)).toEqual(['Take out', 'All of it']);
    press(tree, 'sheet-outside');
    expect(close).not.toHaveBeenCalled();
    tree.again(sheet(false));
    press(tree, 'sheet-outside');
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('an address', () => {
  const G = 'G'.padEnd(56, 'A');
  const M = 'M'.padEnd(69, 'B');
  it('stands in groups of four, in lines of one length', () => {
    expect(groups(G)).toHaveLength(14);
    expect(columnsFor(14, 34.8, 372)).toEqual({ columns: 7, shrink: 1 });
    expect(columnsFor(18, 34.8, 372).columns).toBe(9);
    // Text at 1.3: M… takes a third line sooner than small letters.
    expect(columnsFor(18, 45, 372)).toEqual({ columns: 6, shrink: 1 });
    // The narrow phone: G… keeps its two lines, a little smaller.
    expect(columnsFor(14, 42.4, 320).columns).toBe(7);
    expect(columnsFor(18, 42.4, 320).columns).toBe(6);
  });
  it('is never shortened, and TalkBack hears its two ends', () => {
    const tree = draw(<Address label="Ada’s address">{M}</Address>, PHONE);
    expect(wordsOf(tree).join('')).toBe(M);
    // No width that could cut a group of four.
    for (const cell of tree.root.findAll((n) => n.type === 'Text')) expect(Object.assign({}, ...[cell.props.style].flat(9)).width).toBeUndefined();
    expect(byLabel(tree, 'Ada’s address, starts with M B B B, ends with B B B B')).toBeDefined();
    expect(short(G)).toBe('GAAA…AAAA');
  });
  it('has a code that can be made large', () => {
    const large = jest.fn();
    press(draw(<Code onPress={large}>{G}</Code>), 'QR code of your address');
    expect(large).toHaveBeenCalled();
  });
});
