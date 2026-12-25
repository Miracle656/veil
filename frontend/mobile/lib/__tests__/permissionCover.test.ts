/** The phone asking on the app's behalf is not leaving the app, so nothing says "Locked" behind the question. */
import { coverAway, coverOff, getCover } from '../cover';
import { requestNotificationPermissions } from '../notifications';

let mockAnswer: (value: { granted: boolean }) => void = () => undefined;
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: async () => ({ granted: false }),
  requestPermissionsAsync: () => new Promise((resolve) => (mockAnswer = resolve)),
}));

it('keeps the screen to be seen behind the question about notifications', async () => {
  const asked = requestNotificationPermissions();
  await new Promise((ok) => setTimeout(ok, 5));
  coverAway();
  expect(getCover().is).toBe('off');
  mockAnswer({ granted: true });
  expect(await asked).toBe(true);
  await new Promise((ok) => setTimeout(ok, 520));
  coverAway();
  expect(getCover().is).toBe('away');
  coverOff();
});
