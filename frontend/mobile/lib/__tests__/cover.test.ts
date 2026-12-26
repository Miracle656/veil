/** The cover over a left app: when it comes, and that a passkey is not leaving. */
import { askingOverTheApp, coverAway, coverBack, coverLocked, coverOff, getCover, subscribeToCover, whilePhoneAsks } from '../cover';

const mockAsks = jest.fn();
jest.mock('../nativeCover', () => ({ notePhoneAsks: (asks: boolean) => mockAsks(asks), releaseHeldCover: jest.fn(), HeldCover: null }));

beforeEach(() => {
  jest.useFakeTimers();
  coverOff();
  mockAsks.mockClear();
});
afterEach(() => jest.useRealTimers());

it('covers when the app is left, and says so once', () => {
  const heard = jest.fn();
  const stop = subscribeToCover(heard);
  coverAway();
  coverAway();
  expect(getCover().is).toBe('away');
  expect(heard).toHaveBeenCalledTimes(1);
  coverOff();
  expect(getCover().is).toBe('off');
  stop();
});

it('does not cover while the phone asks for a passkey, and does so again a moment after', async () => {
  let answer: (value: string) => void = () => undefined;
  const asked = whilePhoneAsks(() => new Promise<string>((ok) => (answer = ok)));
  coverAway();
  expect(getCover().is).toBe('off');
  answer('yes');
  await expect(asked).resolves.toBe('yes');
  // The app comes back after the answer does.
  coverAway();
  expect(getCover().is).toBe('off');
  jest.advanceTimersByTime(600);
  coverAway();
  expect(getCover().is).toBe('away');
  // Android is told the same, for the cover it holds up itself.
  expect(mockAsks.mock.calls).toEqual([[true], [false]]);
});

it('counts a refused passkey as answered', async () => {
  const passkeys = askingOverTheApp({ isSupported: () => true, get: jest.fn(async () => { throw new Error('no'); }), create: jest.fn(async () => 'made') });
  await expect(passkeys.get()).rejects.toThrow('no');
  await expect(passkeys.create()).resolves.toBe('made');
  expect(passkeys.isSupported()).toBe(true);
  jest.advanceTimersByTime(600);
  coverAway();
  expect(getCover().is).toBe('away');
});

it('gives the lock the last word', () => {
  const unlocked = jest.fn();
  coverAway();
  coverLocked(unlocked);
  coverAway();
  expect(getCover()).toEqual({ is: 'locked', unlocked });
});

it('lifts when what lay over the app is gone, and never opens a lock that way', () => {
  coverAway();
  coverBack();
  expect(getCover().is).toBe('off');
  coverLocked(jest.fn());
  coverBack();
  expect(getCover().is).toBe('locked');
});
