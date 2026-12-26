/** Who is told how a cash-out or airtime goes on: everybody who has Money on in Notifications. */
import * as Notifications from 'expo-notifications';

import { setNotificationCategory, setNotifOutgoing } from '../notificationPrefs';
import { fireCashOutNotification, fireTopUpNotification, fireTransferNotification } from '../notifications';

jest.mock('expo-notifications', () => ({ scheduleNotificationAsync: jest.fn(), SchedulableTriggerInputTypes: { TIME_INTERVAL: 'timeInterval' } }));
const told = () => (Notifications.scheduleNotificationAsync as jest.Mock).mock.calls.map(([{ content }]) => content.body);
beforeEach(() => jest.clearAllMocks());

it('tells it as the settings are at first, where a payment that went out is not told', async () => {
  await fireCashOutNotification('returned', '/cash-out');
  await fireTopUpNotification('failed');
  await fireTransferNotification({ type: 'sent', eventId: '1' });
  expect(told()).toEqual(['Your USDC was sent back.', 'It did not go through. Look how it stands.']);
});

it('tells nothing with Money off, whatever is on below it', async () => {
  await setNotifOutgoing(true);
  await setNotificationCategory('activity', false);
  await fireCashOutNotification('paid', '/cash-out');
  await fireTopUpNotification('done');
  expect(told()).toEqual([]);
});
