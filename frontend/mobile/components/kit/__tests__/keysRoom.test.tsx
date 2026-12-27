/** Pages with number keys: what has to be seen stands above the keys, on the phones that people have. */
import { byId, COMMON, draw, PHONE, SMALL, textSize } from '../testing';

import { Text } from 'react-native';

import { Amount, amountRoom, Keypad, useMeasures } from '..';

jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));

/** Height, the bar at the top, and what Android keeps at the bottom: 24 for a line, 48 for three buttons. */
const PHONES = [[800, 52, 24], [800, 40, 48], [780, 32, 24], [780, 32, 48], [873, 36, 24], [873, 36, 48], [891, 40, 24], [915, 48, 24], [932, 48, 48], [760, 28, 48], [740, 36, 48], [720, 24, 48]] as const;
const styleOf = (node: { props: Record<string, any> } | undefined) => Object.assign({}, ...[node?.props.style].flat(Infinity).filter(Boolean));
beforeEach(() => textSize(1));

it.each(PHONES)('a phone %i high with bars of %i and %i: the amount leaves room for all the rest', (...it) => {
  const between = it[0] - it[1] - it[2];
  for (const [rest, most] of [[630, 104], [625, 152], [603, 152]]) {
    const { size, short } = amountRoom(between, rest, most);
    expect(size).toBeGreaterThanOrEqual(56);
    expect(size).toBeLessThanOrEqual(most);
    // Where there is no room for the row of parts too, that row goes once something is typed.
    expect(rest - (short ? 48 : 0) + size * 1.08).toBeLessThanOrEqual(between);
  }
});
it('the row of parts stays on a phone 800 high, and the amount is as large as there is room for', () => {
  expect(amountRoom(724, 630, 104)).toEqual({ size: 87, short: false });
  expect(amountRoom(845, 630, 104)).toEqual({ size: 104, short: false });
  expect(amountRoom(656, 630, 104)).toEqual({ size: 68, short: true });
  // On the very smallest it is never less than this: then the page scrolls.
  expect(amountRoom(560, 630, 104)).toEqual({ size: 48, short: true });
});
it.each([[PHONE, 58], [COMMON, 48], [SMALL, 48]])('the keys are lower where there is less room', (on, high) => {
  expect(styleOf(byId(draw(<Keypad value="" onChange={jest.fn()} />, on), 'key-5')).height).toBe(high);
});
it.each([[PHONE, 152], [COMMON, 88]])('an amount of no size of its own is smaller there too', (on, size) => {
  expect(styleOf(byId(draw(<Amount unit="XLM" testID="sum">1</Amount>, on), 'sum')).height).toBe(Math.ceil(size * 1.14));
});
it('larger text takes from the room between the bars', () => {
  const Says = () => <Text testID="says">{useMeasures().between}</Text>;
  const said = (on: typeof PHONE) => byId(draw(<Says />, on), 'says')!.children.join('');
  expect(said(COMMON)).toBe('724');
  textSize(1.3);
  expect(said(COMMON)).toBe('709');
});
