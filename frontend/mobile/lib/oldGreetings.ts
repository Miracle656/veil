/**
 * Takes back greetings that earlier versions of the app left on the phone.
 *
 * Those versions scheduled a notification for Christmas Day and one for New
 * Year's Day, each a year ahead at most. Veil no longer greets anyone, but a
 * notification that is already scheduled outlives an update, so the first
 * start of this version cancels them by the ids they were given.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

/** Set once every greeting has been taken back, so this runs once per phone. */
const DONE_KEY = 'veil_old_greetings_cancelled';

/** The Android channel the greetings had to themselves. */
const GREETINGS_CHANNEL = 'greetings';

/**
 * Every id that can still be waiting. A greeting was scheduled for its next
 * date only, so whatever is still ahead falls in this year or the next.
 */
export function oldGreetingIds(now: Date = new Date()): string[] {
  const year = now.getFullYear();
  return [year, year + 1].flatMap((y) => [
    `veil-greeting-christmas-${y}`,
    `veil-greeting-new-year-${y}`,
  ]);
}

/**
 * Cancel them. Cancelling an id that is not scheduled does nothing. If the
 * phone refuses, the next start tries again; it never throws.
 */
export async function cancelOldGreetings(now: Date = new Date()): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    if ((await AsyncStorage.getItem(DONE_KEY)) === '1') return;
    const steps = oldGreetingIds(now).map((id) => Notifications.cancelScheduledNotificationAsync(id));
    if (Platform.OS === 'android') {
      // Otherwise the phone's settings go on listing "Greetings" for Veil.
      steps.push(Notifications.deleteNotificationChannelAsync(GREETINGS_CHANNEL));
    }
    const results = await Promise.allSettled(steps);
    if (results.every((r) => r.status === 'fulfilled')) await AsyncStorage.setItem(DONE_KEY, '1');
  } catch {
    // Storage would not answer. The next start tries again.
  }
}
