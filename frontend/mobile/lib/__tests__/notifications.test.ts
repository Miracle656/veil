import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  askForNotificationsOnce,
  assertSafePushBody,
  fireCashOutNotification,
  fireTopUpNotification,
  fireTransferNotification,
  keepOldNotificationAnswer,
  routeForNotificationResponse,
} from '../notifications';
import * as Notifications from 'expo-notifications';
import { Keypair } from '@stellar/stellar-sdk';

jest.mock('expo-notifications', () => ({
  scheduleNotificationAsync: jest.fn(),
  getLastNotificationResponseAsync: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: false })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
}));
jest.mock('../notificationPrefs', () => ({
  hydrateNotifPrefs: jest.fn().mockResolvedValue(undefined),
  getNotifIncoming: jest.fn().mockReturnValue(true),
  getNotifOutgoing: jest.fn().mockReturnValue(true),
  getNotificationCategory: jest.fn().mockReturnValue(true),
}));

beforeEach(() => {
  jest.clearAllMocks();
});

describe('assertSafePushBody', () => {
  it('accepts only generic payment text', () => {
    expect(assertSafePushBody('A payment arrived.')).toBe('A payment arrived.');
  });

  it('rejects the natural amount-and-address notification', () => {
    expect(() =>
      assertSafePushBody(
        `Your 5.00 USDC arrived from ${Keypair.random().publicKey()}`
      )
    ).toThrow(/Refusing to send/);
  });

  it('rejects a Stellar address', () => {
    expect(() => assertSafePushBody(`Payment from G${'A'.repeat(55)}.`)).toThrow(
      /Refusing to send/
    );
  });

  it('rejects a contract id', () => {
    expect(() => assertSafePushBody(`Contract C${'A'.repeat(55)} confirmed.`)).toThrow(
      /Refusing to send/
    );
  });

  it('rejects a transaction hash', () => {
    expect(() => assertSafePushBody(`Transaction ${'a'.repeat(64)} confirmed.`)).toThrow(
      /Refusing to send/
    );
  });

  it('rejects an 11-digit identifier without storing a NIN fixture', () => {
    const digits = Array.from({ length: 11 }, (_, i) => String(i % 10)).join('');
    expect(() => assertSafePushBody(`Payment for ${digits}.`)).toThrow(/Refusing to send/);
  });

  it('rejects personal names and other unapproved dynamic text', () => {
    expect(() => assertSafePushBody('Payment received for Jane Doe.')).toThrow(/Refusing to send/);
  });

  it('rejects a decimal amount', () => {
    expect(() => assertSafePushBody('Received 5.00 USDC.')).toThrow(/Refusing to send/);
  });
});

describe('fireTransferNotification', () => {
  it('sends only generic text and an event type/id for local lookup', async () => {
    await fireTransferNotification({ type: 'received', eventId: '123' });

    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({
          body: 'A payment arrived.',
          data: {
            route: '/transactions',
            eventType: 'received',
            eventId: '123',
          },
        }),
      })
    );
  });

  it('refuses an unsafe event id before scheduling a notification', async () => {
    const elevenDigits = Array.from({ length: 11 }, (_, i) => String(i % 10)).join('');
    const refused = ['', 'a b', 'a'.repeat(64), Keypair.random().publicKey(), elevenDigits];
    for (const eventId of refused) {
      await expect(fireTransferNotification({ type: 'received', eventId })).rejects.toThrow(
        /safe activity event id/
      );
    }
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
});

describe('news about naira orders', () => {
  it('goes out for everything there is to say about airtime and cash-outs', async () => {
    for (const news of ['done', 'returning', 'returned', 'failed'] as const) await fireTopUpNotification(news);
    for (const news of ['paid', 'returning', 'returned', 'failed'] as const) await fireCashOutNotification(news, '/cash-out');
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(8);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.objectContaining({ title: 'Your airtime', body: 'It is sent to the phone.', data: { route: '/transactions' } }) }),
    );
  });
});

describe('routeForNotificationResponse', () => {
  const withData = (data: unknown) => ({
    notification: { request: { content: { data } } },
  });

  it('returns the route a transfer notification carries', () => {
    expect(routeForNotificationResponse(withData({ route: '/transactions' }))).toBe(
      '/transactions'
    );
  });

  it('carries only an event type and safe id for local lookup', () => {
    expect(
      routeForNotificationResponse(
        withData({ route: '/transactions', eventType: 'received', eventId: 'w-42' })
      )
    ).toBe('/transactions?eventId=w-42&eventType=received');
  });

  it('carries the id of a contract event', () => {
    const eventId = '0263471823746322432-0000000001';
    expect(
      routeForNotificationResponse(
        withData({ route: '/transactions', eventType: 'sent', eventId })
      )
    ).toBe(`/transactions?eventId=${eventId}&eventType=sent`);
  });

  it('opens the list when the id or the type is not one it knows', () => {
    const route = '/transactions';
    for (const extra of [
      { eventType: 'received' },
      { eventType: 'received', eventId: 'a b' },
      { eventType: 'received', eventId: Keypair.random().publicKey() },
      { eventType: 'other', eventId: 'w-42' },
    ]) {
      expect(routeForNotificationResponse(withData({ route, ...extra }))).toBe(route);
    }
  });

  it('returns null when there is no data, so a tap is a no-op not a crash', () => {
    expect(routeForNotificationResponse(withData(undefined))).toBeNull();
    expect(routeForNotificationResponse({})).toBeNull();
    expect(routeForNotificationResponse(null)).toBeNull();
  });

  it('ignores a route that is not an in-app path', () => {
    // Refuses anything that is not a leading-slash route, so a malformed or
    // injected payload cannot send the user somewhere unexpected.
    expect(routeForNotificationResponse(withData({ route: 'https://evil.example' }))).toBeNull();
    expect(routeForNotificationResponse(withData({ route: 42 }))).toBeNull();
  });
});

describe('who was asked before', () => {
  beforeEach(() => AsyncStorage.clear());

  it('is not asked again after the update', async () => {
    await AsyncStorage.setItem('veil_seen_welcome', '1');
    await keepOldNotificationAnswer();
    expect(await askForNotificationsOnce()).toBe(false);
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('and somebody new is asked once, also when the app was opened again since', async () => {
    await keepOldNotificationAnswer();
    await AsyncStorage.setItem('veil_seen_welcome', '1');
    await keepOldNotificationAnswer();
    expect(await askForNotificationsOnce()).toBe(true);
    expect(await askForNotificationsOnce()).toBe(false);
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  });
});
