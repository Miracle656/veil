/**
 * The first tour, which is one card on Home after the first wallet, about how to be paid
 * (components/home/FirstTour.tsx): whether it is over on this phone, and word of it when
 * it ends, for what waits for that.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { hasSeenWhatsNew, markWhatsNewSeen } from './whatsNew';

/** Set when somebody has gone through the tour or skipped it. */
export const SEEN_TUTORIAL_KEY = 'veil_seen_tutorial';

const listeners = new Set<() => void>();

export async function hasToured(): Promise<boolean> {
  return (await AsyncStorage.getItem(SEEN_TUTORIAL_KEY).catch(() => null)) === '1';
}

export async function noteToured(): Promise<void> {
  // A failed write only means that the tour comes once more.
  await AsyncStorage.setItem(SEEN_TUTORIAL_KEY, '1').catch(() => undefined);
  for (const listener of listeners) listener();
}

/** Whether somebody is new here. Who has seen What's new is not. */
export async function isFirstTour(): Promise<boolean> {
  return !(await hasToured()) && !(await hasSeenWhatsNew());
}

/** It was closed, or has done what it is for. What is in the app now is not news to them: What's new comes with the next release. */
export async function endFirstTour(): Promise<void> {
  if (await hasToured()) return;
  await markWhatsNewSeen();
  await noteToured();
}

export function subscribeToTour(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
