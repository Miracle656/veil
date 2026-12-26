import { act, byId, draw, press, SMALL, wordsOf, type Tree } from '../components/kit/testing';

import VerifyScreen from '../app/verify';

const mockDismissTo = jest.fn();
let mockNetwork = 'mainnet';
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true, dismissTo: (...a: unknown[]) => mockDismissTo(...a) };
  return { useRouter: () => router, useLocalSearchParams: () => mockParams, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
const mock = { provisionCustomer: jest.fn(), submitKyc: jest.fn(), setNairaVerified: jest.fn(), setNairaKycMismatch: jest.fn() };
jest.mock('../lib/onramp', () => ({
  ...jest.requireActual('../lib/onramp'),
  getCustomerRef: async () => 'veil_customer',
  loadVerifyDetails: async () => null,
  saveVerifyDetails: jest.fn(async () => undefined),
  ...Object.fromEntries(['provisionCustomer', 'submitKyc', 'setNairaVerified', 'setNairaKycMismatch'].map((name) => [name, (...args: unknown[]) => (mock as Record<string, jest.Mock>)[name](...args)])),
}));

let tree: Tree;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 4)));
};
const type = (id: string, words: string) => act(() => tree.root.findAll((n) => n.props.testID === id && typeof n.props.onChangeText === 'function').pop()!.props.onChangeText(words));
const has = (words: string) => wordsOf(tree).join(' ').includes(words);
const show = async (phone?: typeof SMALL) => {
  tree = draw(<VerifyScreen />, phone);
  await settle();
};
/** Eleven digits that are nobody's. */
const DIGITS = '0'.repeat(11);
const toTheNumber = async () => {
  type('verify-first', 'Ada');
  type('verify-last', 'Obi');
  type('verify-email', 'ada@example.com');
  type('verify-phone', '0803 000 0000');
  press(tree, 'verify-to-nin');
  await settle();
  type('verify-digits', DIGITS);
};

beforeEach(() => {
  mockNetwork = 'mainnet';
  mockParams = { returnTo: '/airtime', label: 'Airtime', summary: 'Airtime, ₦500' };
  for (const one of [...Object.values(mock), mockDismissTo]) one.mockReset().mockResolvedValue(undefined);
  mock.provisionCustomer.mockResolvedValue({ verified: false });
  mock.submitKyc.mockResolvedValue({ verified: true });
});
afterEach(() => act(() => tree.unmount()));

it('takes no NIN on the test network, where it would be used up for nothing', async () => {
  mockNetwork = 'testnet';
  await show();
  expect(byId(tree, 'verify-real-money')).toBeTruthy();
  expect(byId(tree, 'verify-first')).toBeUndefined();
});

it('asks who and then the number, and goes back to where the person was', async () => {
  await show(SMALL);
  press(tree, 'verify-to-nin');
  expect(byId(tree, 'verify-nin')).toBeUndefined();
  await toTheNumber();
  press(tree, 'verify-check');
  await settle();
  expect(mock.submitKyc).toHaveBeenCalledWith('veil_customer', DIGITS);
  // Typed as people write it at home, sent with its country.
  expect(mock.provisionCustomer).toHaveBeenCalledWith(expect.objectContaining({ phone: '+2348030000000' }));
  expect(byId(tree, 'verify-done')).toBeTruthy();
  press(tree, 'verify-finish');
  expect(mockDismissTo).toHaveBeenCalledWith('/airtime');
});

it('says that the number was never looked at when the details were refused', async () => {
  mock.provisionCustomer.mockRejectedValue(new Error('email is not valid'));
  await show();
  await toTheNumber();
  press(tree, 'verify-check');
  await settle();
  expect(byId(tree, 'verify-details-refused')).toBeTruthy();
  expect(has('it was not looked at and is not used up')).toBe(true);
  expect(has('Nothing was kept')).toBe(false);
  expect(mock.submitKyc).not.toHaveBeenCalled();
  press(tree, 'verify-edit');
  expect(byId(tree, 'verify-who')).toBeTruthy();
});

it('empties the number after a refusal', async () => {
  mock.submitKyc.mockResolvedValue({ verified: false });
  await show();
  await toTheNumber();
  press(tree, 'verify-check');
  await settle();
  press(tree, 'verify-again');
  expect(byId(tree, 'verify-digits')!.props.value).toBe('');
});

it('does not offer to try again when the NIN belongs to another reference', async () => {
  mock.submitKyc.mockRejectedValue(Object.assign(new Error('used'), { code: 'nin_already_used' }));
  await show();
  await toTheNumber();
  press(tree, 'verify-check');
  await settle();
  expect(byId(tree, 'verify-stranded')).toBeTruthy();
  expect(byId(tree, 'verify-again')).toBeUndefined();
  expect(mock.setNairaKycMismatch).toHaveBeenCalledWith(true);
});

it('says that nobody knows when the answer got lost, and asks for the NIN again only if it was not checked', async () => {
  mock.submitKyc.mockRejectedValue(new Error('The service did not respond in time.'));
  await show();
  await toTheNumber();
  press(tree, 'verify-check');
  await settle();
  expect(byId(tree, 'verify-unknown')).toBeTruthy();
  expect(has('did not verify')).toBe(false);
  expect(has('used up')).toBe(false);
  press(tree, 'verify-ask-again');
  await settle();
  expect(byId(tree, 'verify-digits')!.props.value).toBe('');

  type('verify-digits', DIGITS);
  press(tree, 'verify-check');
  await settle();
  mock.provisionCustomer.mockResolvedValue({ verified: true });
  press(tree, 'verify-ask-again');
  await settle();
  expect(byId(tree, 'verify-done')).toBeTruthy();
  expect(mock.submitKyc).toHaveBeenCalledTimes(2);
});

it('says of a NIN that was looked at and refused that it did not verify', async () => {
  mock.submitKyc.mockRejectedValue(Object.assign(new Error('no'), { code: 'nin_verification_failed' }));
  await show();
  await toTheNumber();
  press(tree, 'verify-check');
  await settle();
  expect(byId(tree, 'verify-refused')).toBeTruthy();
  expect(has('Your NIN was not kept, and it is not used up.')).toBe(true);
});
