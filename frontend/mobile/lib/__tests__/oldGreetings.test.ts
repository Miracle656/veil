import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { cancelOldGreetings, oldGreetingIds } from '../oldGreetings';

const mockCancel = jest.fn();
const mockSchedule = jest.fn();
const mockDeleteChannel = jest.fn();

jest.mock('expo-notifications', () => ({
  cancelScheduledNotificationAsync: (...a: unknown[]) => mockCancel(...a),
  scheduleNotificationAsync: (...a: unknown[]) => mockSchedule(...a),
  deleteNotificationChannelAsync: (...a: unknown[]) => mockDeleteChannel(...a),
}));

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h, 0, 0);

/** The ids an earlier version had waiting on the phone after a start at `now`. */
function waitingAfter(now: Date): string[] {
  const next = (month: number, day: number) => {
    const year = now.getFullYear();
    return new Date(year, month, day, 9) > now ? year : year + 1;
  };
  return [`veil-greeting-christmas-${next(11, 25)}`, `veil-greeting-new-year-${next(0, 1)}`];
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockCancel.mockReset().mockResolvedValue(undefined);
  mockDeleteChannel.mockReset().mockResolvedValue(undefined);
  mockSchedule.mockReset();
});

describe('oldGreetingIds', () => {
  it.each([
    ['on 24 December, for tomorrow and New Year', at(2026, 12, 24), at(2026, 12, 24)],
    ['on Boxing Day, last opened before Christmas', at(2026, 12, 20), at(2026, 12, 26)],
    ['on Boxing Day, last opened that day', at(2026, 12, 26), at(2026, 12, 26)],
    ['in March, last opened in January', at(2027, 1, 5), at(2027, 3, 1)],
    ['on Christmas morning before 9', at(2026, 12, 25, 8), at(2026, 12, 25, 8)],
  ])('covers what is still waiting %s', (_label, lastOldStart, firstNewStart) => {
    const ids = oldGreetingIds(firstNewStart);
    const stillAhead = waitingAfter(lastOldStart).filter((id) => {
      const year = Number(id.slice(-4));
      const when = id.includes('christmas') ? new Date(year, 11, 25, 9) : new Date(year, 0, 1, 9);
      return when > firstNewStart;
    });
    expect(stillAhead.length).toBeGreaterThan(0);
    for (const id of stillAhead) expect(ids).toContain(id);
  });
});

describe('cancelOldGreetings', () => {
  it('cancels them by their ids at the first start, and schedules nothing', async () => {
    await cancelOldGreetings(at(2026, 12, 24));
    const ids = mockCancel.mock.calls.map(([id]) => id);
    expect(ids).toEqual(oldGreetingIds(at(2026, 12, 24)));
    expect(ids).toEqual(expect.arrayContaining(['veil-greeting-christmas-2026', 'veil-greeting-new-year-2027']));
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('does it once: the next start has nothing left to do', async () => {
    await cancelOldGreetings(at(2026, 12, 24));
    mockCancel.mockClear();
    await cancelOldGreetings(at(2026, 12, 25));
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('tries again at the next start when the phone refused, and never throws', async () => {
    mockCancel.mockRejectedValueOnce(new Error('not now'));
    await expect(cancelOldGreetings(at(2026, 12, 24))).resolves.toBeUndefined();
    // One refusal does not leave the others waiting.
    expect(mockCancel).toHaveBeenCalledTimes(oldGreetingIds(at(2026, 12, 24)).length);
    mockCancel.mockClear();
    await cancelOldGreetings(at(2026, 12, 25, 8));
    expect(mockCancel).toHaveBeenCalledWith('veil-greeting-christmas-2026');
  });

  it('takes the Greetings entry out of the phone’s settings, on Android only', async () => {
    const os = Platform.OS;
    try {
      Platform.OS = 'android';
      await cancelOldGreetings(at(2026, 12, 24));
      expect(mockDeleteChannel).toHaveBeenCalledWith('greetings');

      await AsyncStorage.clear();
      mockDeleteChannel.mockClear();
      Platform.OS = 'ios';
      await cancelOldGreetings(at(2026, 12, 24));
      expect(mockDeleteChannel).not.toHaveBeenCalled();
    } finally {
      Platform.OS = os;
    }
  });
});
