/**
 * Seasonal greetings: a notification on Christmas Day and on New Year's Day.
 *
 * They are scheduled on the phone itself, ahead of time, so they arrive
 * whether or not the app is open and without any server knowing who the
 * person is. Nothing here asks for permission: a greeting is not worth a
 * permission prompt, so it is only scheduled for someone who already allows
 * Veil's notifications.
 *
 * The rules (which greetings are still to come, and when) are plain functions
 * so they can be tested without a phone.
 */

import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export interface Greeting {
  /** Stable, so scheduling it again replaces it instead of adding a second. */
  id: string;
  /** When it arrives, by the phone's own clock. */
  at: Date;
  title: string;
  body: string;
}

/** 9 in the morning: late enough not to wake anyone, early enough to be first. */
const GREETING_HOUR = 9;

export const GREETINGS_CHANNEL = 'greetings';

/**
 * The greetings still ahead of `now`.
 *
 * Christmas is 25 December; New Year is 1 January. One that has already
 * passed is left out, so installing the app on Boxing Day does not produce a
 * late "Merry Christmas". Only the next occurrence of each is returned: the
 * app runs this at every launch, so next year's are picked up in their turn.
 */
export function upcomingGreetings(now: Date = new Date()): Greeting[] {
  const year = now.getFullYear();
  const next = (month: number, day: number): Date => {
    const thisYear = new Date(year, month, day, GREETING_HOUR, 0, 0, 0);
    return thisYear.getTime() > now.getTime() ? thisYear : new Date(year + 1, month, day, GREETING_HOUR, 0, 0, 0);
  };

  const christmas = next(11, 25);
  const newYear = next(0, 1);

  return [
    {
      id: `veil-greeting-christmas-${christmas.getFullYear()}`,
      at: christmas,
      title: 'Merry Christmas from Veil \u{1F384}',
      body: 'Wishing you and everyone you love a joyful day.',
    },
    {
      id: `veil-greeting-new-year-${newYear.getFullYear()}`,
      at: newYear,
      title: `Happy New Year from Veil \u{1F389}`,
      body: `Here is to a good ${newYear.getFullYear()}. Thank you for being with us.`,
    },
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * Schedule the greetings on this phone. Safe to call at every launch.
 *
 * Returns how many were scheduled; 0 when notifications are not allowed or
 * anything goes wrong. A greeting must never be the reason the app misbehaves,
 * so every failure is swallowed.
 */
export async function scheduleSeasonalGreetings(now: Date = new Date()): Promise<number> {
  if (Platform.OS === 'web') return 0;
  try {
    const permission = (await Notifications.getPermissionsAsync()) as { granted?: boolean };
    if (!permission.granted) return 0;

    if (Platform.OS === 'android') {
      // Its own quiet channel: a greeting is not a payment, and someone who
      // wants no greetings can switch this one off and keep the rest.
      await Notifications.setNotificationChannelAsync(GREETINGS_CHANNEL, {
        name: 'Greetings',
        description: 'A note from Veil on Christmas Day and New Year’s Day',
        importance: Notifications.AndroidImportance.DEFAULT,
        sound: null,
      });
    }

    let scheduled = 0;
    for (const greeting of upcomingGreetings(now)) {
      await Notifications.scheduleNotificationAsync({
        // The same identifier each time, so this replaces what is there.
        identifier: greeting.id,
        content: { title: greeting.title, body: greeting.body, sound: false },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: greeting.at,
          channelId: GREETINGS_CHANNEL,
        },
      });
      scheduled += 1;
    }
    return scheduled;
  } catch {
    return 0;
  }
}
