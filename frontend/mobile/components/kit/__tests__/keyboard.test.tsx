/** Room for the keyboard is laid out once each way, by React; what follows it frame by frame only moves. */
import { readFileSync } from 'fs';
import { join } from 'path';

import { act, draw, wordsOf } from '../testing';

type Heard = (event: { height: number }) => void;
const mockHeard = new Map<string, Heard>();
const mockGone = jest.fn();
jest.mock('react-native-keyboard-controller', () => ({
  KeyboardEvents: { addListener: (name: string, heard: Heard) => (mockHeard.set(name, heard), { remove: () => mockGone(name) }) },
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }),
}));

import { useKeyboardRoom, useMeasures, Words } from '..';

function Room() {
  const { bottom } = useMeasures();
  return <Words>{`${useKeyboardRoom() + bottom}`}</Words>;
}

it('is there from the moment the keyboard begins to come, and gone from the moment it begins to go', () => {
  const tree = draw(<Room />);
  const closed = wordsOf(tree)[0];
  act(() => mockHeard.get('keyboardWillShow')!({ height: 320 }));
  expect(wordsOf(tree)).toEqual(['320']);
  act(() => mockHeard.get('keyboardWillHide')!({ height: 0 }));
  expect(wordsOf(tree)).toEqual([closed]);
  act(() => tree.unmount());
  expect(mockGone).toHaveBeenCalledTimes(mockHeard.size);
});

it.each(['components/kit/Sheet.tsx', 'components/VeilTabBar.tsx'])('%s follows it by moving alone', (file) => {
  const code = readFileSync(join(__dirname, '../../..', file), 'utf8');
  const styles = code.split('useAnimatedStyle(').slice(1).map((after) => after.slice(0, after.indexOf('\n')));
  expect(styles.length).toBeGreaterThan(0);
  for (const style of styles) expect(style).not.toMatch(/\b(height|width|top|bottom|margin\w*|padding\w*): /);
});
