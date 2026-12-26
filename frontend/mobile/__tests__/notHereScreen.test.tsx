/** The screen a link lands on when what it names is not in the app. */
import { act, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import NotHereScreen from '../app/not-here';

const mockReplace = jest.fn();
let mockPage: string | undefined;
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace }),
  useLocalSearchParams: () => ({ page: mockPage }),
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));

it('says that it is not in Veil, and leads Home', () => {
  mockPage = 'betting';
  const tree = draw(<NotHereScreen />, SMALL);
  expect(wordsOf(tree)).toContain('Betting is not in Veil');
  press(tree, 'not-here-home');
  // "/" sorts people: Home with a wallet, the welcome screen without one.
  expect(mockReplace).toHaveBeenCalledWith('/');
  act(() => tree.unmount());
});
