/**
 * Register this install for remote push once the user has a wallet (#1273).
 *
 * Mounted once at the app root. It waits until the user is inside the main tabs
 * AND a wallet exists on this network AND the first tour is over, then asks for notification permission
 * (the same path local notifications use) and registers the push token. A
 * permission dialog shown to someone who has not yet seen the app is one that
 * gets refused, so nothing here runs during onboarding.
 *
 * Every wallet path — create, recover, passkey login, a classic import — ends in
 * the tabs with an address saved, so keying on that covers them all without
 * touching each flow.
 */

import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useSegments } from 'expo-router';

import { hasToured, subscribeToTour } from '../lib/firstTour';
import { ensurePushRegistration, watchPushTokenRotation } from '../lib/pushToken';
import { getWalletAddress } from '../lib/walletStore';

/** One attempt per app session; a relaunch tries again, and the registry upsert is idempotent. */
let attempted = false;
let stopWatching: (() => void) | null = null;

/** How long to wait for an answer to the question before giving up on it. */
const QUESTION_WAIT_MS = 10_000;

let settle: () => void = () => undefined;
let settled = new Promise<void>((resolve) => {
  settle = resolve;
});

/**
 * Whether the phone's question about notifications is out of the way: answered,
 * or not coming. Resolves false when it may still be on screen, so that nothing
 * else of the app opens on top of it or under it.
 */
export async function notificationQuestionSettled(waitMs = QUESTION_WAIT_MS): Promise<boolean> {
  if (Platform.OS === 'web') return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = await Promise.race([
    settled.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
    }),
  ]);
  clearTimeout(timer);
  return answer;
}

/** Statuses after which a later token rotation is worth re-registering. */
const WATCH_AFTER = new Set(['registered', 'no-registry', 'failed']);

/**
 * Run one registration if the user is in the app and has a wallet. Exported for
 * tests; the hook is the only production caller.
 */
export async function maybeRegisterForPush(
  inTabs: boolean,
  deps: {
    walletAddress?: () => Promise<string | null>;
    toured?: () => Promise<boolean>;
    register?: typeof ensurePushRegistration;
    watch?: typeof watchPushTokenRotation;
  } = {},
): Promise<void> {
  if (attempted || !inTabs || Platform.OS === 'web') return;
  const address = await (deps.walletAddress ?? getWalletAddress)();
  // Not over the first tour: a question about something nobody has explained yet
  // gets a no.
  if (!address || !(await (deps.toured ?? hasToured)()) || attempted) return;
  attempted = true;

  const result = await (deps.register ?? ensurePushRegistration)().finally(settle);
  if (WATCH_AFTER.has(result.status) && !stopWatching) {
    stopWatching = (deps.watch ?? watchPushTokenRotation)();
  }
}

/** Forget the session's attempt and stop watching. Tests only. */
export function resetPushRegistrationForTests(): void {
  attempted = false;
  settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  stopWatching?.();
  stopWatching = null;
}

export function usePushRegistration(): void {
  const segments = useSegments();
  const inTabs = segments[0] === '(tabs)';

  useEffect(() => {
    void maybeRegisterForPush(inTabs);
    return subscribeToTour(() => void maybeRegisterForPush(inTabs));
  }, [inTabs]);
}
