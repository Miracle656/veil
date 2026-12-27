/** The cover over a left app: when it comes, and that a passkey is not leaving. */
import { AppState, type AppStateStatus } from 'react-native';

import { askingOverTheApp, coverAway, coverBack, coverLocked, coverOff, getCover, subscribeToCover, whilePhoneAsks } from '../cover';

const mockAsks = jest.fn();
jest.mock('../nativeCover', () => ({ notePhoneAsks: (asks: boolean) => mockAsks(asks), releaseHeldCover: jest.fn(), HeldCover: null }));

/** The phone, telling the app that it goes away or is in front again. */
const heard = new Set<(state: AppStateStatus) => void>();
const phone = (state: AppStateStatus) => [...heard].forEach((hear) => hear(state));

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, hear) => {
    heard.add(hear);
    return { remove: () => void heard.delete(hear) } as ReturnType<typeof AppState.addEventListener>;
  });
  coverOff();
  mockAsks.mockClear();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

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

it.each(['get', 'create'] as const)('takes a passkey question (%s) that Android threw away as closed, and covers the money again', async (what) => {
  let answer: (value: string) => void = () => undefined;
  const never = () => new Promise<string>((ok) => (answer = ok));
  const passkeys = askingOverTheApp({ get: never, create: never });
  const seen: unknown[] = [];
  void passkeys[what]().then((value) => seen.push(value));
  // The sheet opens. Home, then the icon of the app: the sheet is gone.
  phone('background');
  await jest.advanceTimersByTimeAsync(20_000);
  phone('active');
  await jest.advanceTimersByTimeAsync(4_900);
  expect(seen).toEqual([]);
  await jest.advanceTimersByTimeAsync(200);
  expect(seen).toEqual([null]);
  answer('late');
  await jest.advanceTimersByTimeAsync(600);
  expect(seen).toEqual([null]);
  coverAway();
  expect(getCover().is).toBe('away');
  expect(mockAsks.mock.calls).toEqual([[true], [false]]);
  expect(heard.size).toBe(0);
});

it('leaves a lock up when the passkey question under it is given up', async () => {
  const unlocked = jest.fn();
  const seen: unknown[] = [];
  void askingOverTheApp({ get: () => new Promise<string>(() => undefined), create: jest.fn() }).get().then((value) => seen.push(value));
  phone('background');
  phone('active');
  coverLocked(unlocked);
  await jest.advanceTimersByTimeAsync(6_000);
  expect(seen).toEqual([null]);
  expect(getCover()).toEqual({ is: 'locked', unlocked });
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
