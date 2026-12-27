import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

import { askPhoneLock } from '../startLock';

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  getEnrolledLevelAsync: jest.fn(),
  authenticateAsync: jest.fn(),
  cancelAuthenticate: jest.fn(async () => undefined),
}));
jest.mock('../walletStore', () => ({}));

const level = LocalAuthentication.getEnrolledLevelAsync as jest.Mock;
const authenticate = LocalAuthentication.authenticateAsync as jest.Mock;
const takeBack = LocalAuthentication.cancelAuthenticate as jest.Mock;
const os = Platform.OS;

beforeEach(() => {
  jest.clearAllMocks();
  Platform.OS = 'android';
  level.mockResolvedValue(1);
});
afterAll(() => {
  Platform.OS = os;
});

it('unlocks on the right answer, and takes a PIN as well as a fingerprint', async () => {
  authenticate.mockResolvedValue({ success: true });
  expect(await askPhoneLock()).toBe('unlocked');
  expect(authenticate).toHaveBeenCalledWith(
    expect.objectContaining({ disableDeviceFallback: false }),
  );
});

it('stays locked when the person closes the question', async () => {
  authenticate.mockResolvedValue({ success: false, error: 'user_cancel' });
  expect(await askPhoneLock()).toBe('cancelled');
});

it.each(['app_cancel', 'lockout', 'not_available', 'unknown'])(
  'stays locked on %s',
  async (error) => {
    authenticate.mockResolvedValue({ success: false, error });
    expect(await askPhoneLock()).toBe('failed');
  },
);

it('takes back a question that the phone still holds from before, and asks once more', async () => {
  // Android drew the app anew while the first one was open: its answer never comes, and no other is let through.
  authenticate.mockResolvedValueOnce({ success: false, error: 'app_cancel' }).mockResolvedValueOnce({ success: true });
  expect(await askPhoneLock()).toBe('unlocked');
  expect(takeBack).toHaveBeenCalledTimes(1);
  expect(takeBack.mock.invocationCallOrder[0]).toBeGreaterThan(authenticate.mock.invocationCallOrder[0]);
  expect(takeBack.mock.invocationCallOrder[0]).toBeLessThan(authenticate.mock.invocationCallOrder[1]);
});

it('asks no third time, and on an iPhone no second time', async () => {
  authenticate.mockResolvedValue({ success: false, error: 'app_cancel' });
  expect(await askPhoneLock()).toBe('failed');
  expect(authenticate).toHaveBeenCalledTimes(2);
  Platform.OS = 'ios';
  expect(await askPhoneLock()).toBe('failed');
  expect(authenticate).toHaveBeenCalledTimes(3);
});

it('does not ask a phone that has no lock', async () => {
  level.mockResolvedValue(0);
  expect(await askPhoneLock()).toBe('no-phone-lock');
  expect(authenticate).not.toHaveBeenCalled();
});

it('believes Android when it says there is nothing to ask for', async () => {
  level.mockRejectedValue(new Error('no level'));
  authenticate.mockResolvedValue({ success: false, error: 'not_enrolled' });
  expect(await askPhoneLock()).toBe('no-phone-lock');

  // On an iPhone the same word only means that no face is saved.
  Platform.OS = 'ios';
  expect(await askPhoneLock()).toBe('failed');
});

it('stays locked when the phone throws', async () => {
  authenticate.mockRejectedValue(new Error('no activity'));
  expect(await askPhoneLock()).toBe('failed');
});
