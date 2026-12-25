/** The app asks about notifications by itself once. After a no, only Settings asks. */
const mockGet = jest.fn();
const mockRequest = jest.fn(async () => ({ granted: false }));
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: () => mockGet(),
  requestPermissionsAsync: () => mockRequest(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';

import { askForNotificationsOnce } from '../notifications';

beforeEach(async () => {
  mockRequest.mockClear();
  await AsyncStorage.clear();
});

it('asks on a new phone, where Android already says "denied", and then not again', async () => {
  mockGet.mockResolvedValue({ granted: false, status: 'denied', canAskAgain: true });

  expect(await askForNotificationsOnce()).toBe(false);
  expect(mockRequest).toHaveBeenCalledTimes(1);

  expect(await askForNotificationsOnce()).toBe(false);
  expect(mockRequest).toHaveBeenCalledTimes(1);
});

it('has nothing to ask where it is allowed', async () => {
  mockGet.mockResolvedValue({ granted: true, status: 'granted' });
  expect(await askForNotificationsOnce()).toBe(true);
  expect(mockRequest).not.toHaveBeenCalled();
});
