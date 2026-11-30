const mockSchedule = jest.fn();
const mockPermissions = jest.fn();
const mockChannel = jest.fn();

jest.mock('expo-notifications', () => ({
  scheduleNotificationAsync: (...a: unknown[]) => mockSchedule(...a),
  getPermissionsAsync: (...a: unknown[]) => mockPermissions(...a),
  requestPermissionsAsync: jest.fn(),
  setNotificationChannelAsync: (...a: unknown[]) => mockChannel(...a),
  AndroidImportance: { DEFAULT: 3 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));

import * as Notifications from 'expo-notifications';

import { GREETINGS_CHANNEL, scheduleSeasonalGreetings, upcomingGreetings } from '../seasonalGreetings';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h, 0, 0);

describe('upcomingGreetings', () => {
  it('on 30 November: Christmas this year, then New Year next year, at 9 in the morning', () => {
    const [first, second] = upcomingGreetings(at(2026, 11, 30));
    expect(first.title).toMatch(/Merry Christmas/);
    expect(first.at).toEqual(new Date(2026, 11, 25, 9, 0, 0, 0));
    expect(second.title).toMatch(/Happy New Year/);
    expect(second.at).toEqual(new Date(2027, 0, 1, 9, 0, 0, 0));
    expect(second.body).toMatch(/2027/);
  });

  it('does not wish a late Merry Christmas to someone who installs on Boxing Day', () => {
    const greetings = upcomingGreetings(at(2026, 12, 26));
    expect(greetings[0].title).toMatch(/Happy New Year/);
    expect(greetings[0].at.getFullYear()).toBe(2027);
    // Christmas is now next year's.
    expect(greetings[1].at).toEqual(new Date(2027, 11, 25, 9, 0, 0, 0));
  });

  it('on Christmas morning before 9 it is still to come; after 9 it has gone', () => {
    expect(upcomingGreetings(at(2026, 12, 25, 8))[0].at).toEqual(new Date(2026, 11, 25, 9, 0, 0, 0));
    expect(upcomingGreetings(at(2026, 12, 25, 10)).find((g) => /Christmas/.test(g.title))!.at.getFullYear()).toBe(2027);
  });

  it('never returns a greeting in the past, and always exactly two', () => {
    for (const now of [at(2026, 1, 1, 10), at(2026, 6, 15), at(2026, 12, 31, 23), at(2027, 1, 1, 8)]) {
      const greetings = upcomingGreetings(now);
      expect(greetings).toHaveLength(2);
      for (const g of greetings) expect(g.at.getTime()).toBeGreaterThan(now.getTime());
    }
  });

  it('gives each greeting an identifier that is the same every time it is asked', () => {
    const a = upcomingGreetings(at(2026, 11, 30)).map((g) => g.id);
    const b = upcomingGreetings(at(2026, 12, 10)).map((g) => g.id);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(2);
  });

  it('says nothing about money, and asks for nothing', () => {
    for (const g of upcomingGreetings(at(2026, 11, 30))) {
      expect(`${g.title} ${g.body}`).not.toMatch(/buy|send|fee|top.?up|offer|free|win|\$|₦/i);
    }
  });
});

describe('scheduleSeasonalGreetings', () => {
  beforeEach(() => {
    mockSchedule.mockReset().mockResolvedValue('id');
    mockPermissions.mockReset().mockResolvedValue({ granted: true });
    mockChannel.mockReset().mockResolvedValue(null);
  });

  it('schedules both, by date, under stable identifiers', async () => {
    await expect(scheduleSeasonalGreetings(at(2026, 11, 30))).resolves.toBe(2);
    expect(mockSchedule).toHaveBeenCalledTimes(2);
    const first = mockSchedule.mock.calls[0][0];
    expect(first.identifier).toBe('veil-greeting-christmas-2026');
    expect(first.trigger).toEqual({ type: 'date', date: new Date(2026, 11, 25, 9, 0, 0, 0), channelId: GREETINGS_CHANNEL });
    expect(mockSchedule.mock.calls[1][0].identifier).toBe('veil-greeting-new-year-2027');
  });

  it('does nothing, and never asks, when notifications are not allowed', async () => {
    mockPermissions.mockResolvedValue({ granted: false });
    await expect(scheduleSeasonalGreetings(at(2026, 11, 30))).resolves.toBe(0);
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('swallows a failure: a greeting is never the reason the app misbehaves', async () => {
    mockSchedule.mockRejectedValue(new Error('exact alarms not permitted'));
    await expect(scheduleSeasonalGreetings(at(2026, 11, 30))).resolves.toBe(0);
    mockPermissions.mockRejectedValue(new Error('boom'));
    await expect(scheduleSeasonalGreetings(at(2026, 11, 30))).resolves.toBe(0);
  });
});
