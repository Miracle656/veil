import { act, byId, draw, press, wordsOf } from '../kit/testing';

import { VeilTabBar } from '../VeilTabBar';

jest.mock('expo-router', () => ({ useFocusEffect: () => undefined }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
let mockNetwork = 'testnet';

const navigate = jest.fn();
const bar = (name: string) => draw(<VeilTabBar state={{ index: 0, routes: [{ name, key: name }] } as never} navigation={{ navigate } as never} />);

it('has the four places, says which one is in front, and leads to the others', () => {
  const tree = bar('activity');
  expect(['tab-dashboard', 'tab-services', 'tab-activity', 'tab-agent'].map((id) => byId(tree, id)!.props.accessibilityLabel)).toEqual(['Home', 'Services', 'Activity', 'Agent']);
  expect(byId(tree, 'tab-activity')!.props.accessibilityState).toMatchObject({ selected: true });
  press(tree, 'tab-services');
  press(tree, 'tab-activity');
  expect(navigate.mock.calls).toEqual([['services']]);
  act(() => tree.unmount());
});

it('is not there over an address that only leads on', () => {
  const hidden = bar('earn');
  expect(wordsOf(hidden)).toEqual([]);
  act(() => hidden.unmount());
});
