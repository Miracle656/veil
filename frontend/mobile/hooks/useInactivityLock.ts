import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { usePathname, useRouter, useSegments } from 'expo-router';

import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as LocalAuthentication from 'expo-local-authentication';

import { createIdleWatcher } from '../lib/appLock';
import { noteLockDue, noteLockShown, rememberLockReturn } from '../lib/lockReturn';
import { getWalletAddress } from '../lib/walletStore';

/** True in Expo Go, where native passkeys don't exist. */
const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/**
 * Locks the wallet after inactivity or when the app is backgrounded, so a lost
 * or borrowed phone doesn't expose funds.
 *
 * The countdown lives in `lib/appLock.ts`; this hook wires it to React Native's
 * `AppState` and expo-router. Sending the app to the background locks it
 * immediately; returning to the foreground restarts the idle countdown. Either
 * trigger routes to `/lock`, which re-prompts a biometric and then returns to
 * the screen the lock covered (lib/lockReturn.ts). It re-arms itself off the
 * current route so it never fights the lock screen it just pushed.
 *
 * The lock only arms once a wallet exists. Before then there is nothing to
 * protect, and `/lock` would be a dead end — there is no passkey to unlock with —
 * so an onboarding user must never be sent there. (This is also what stops a
 * fresh install from being trapped on the lock screen the moment Expo Go hands
 * off to the project and fires an `AppState` background event.)
 *
 * Mount once at the app root (alongside the connectivity gate in `_layout.tsx`).
 */
export function useInactivityLock(): void {
  const router = useRouter();
  const segments = useSegments();
  const pathname = usePathname();
  const onLockRoute = segments[0] === 'lock';

  // Held in a ref rather than read through the effect's closure: the effect
  // owns the idle countdown, and restarting that on every navigation would
  // reset the timer each time the user moved between screens.
  const pathRef = useRef(pathname);
  useEffect(() => {
    pathRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    // Already locked — don't re-arm on top of the lock screen.
    if (onLockRoute) {
      noteLockShown();
      return;
    }

    let cancelled = false;
    let cleanup: (() => void) | undefined;

    (async () => {
      const wallet = await getWalletAddress().catch(() => null);
      if (cancelled || !wallet) return; // no wallet → never lock

      // The lock screen can only be dismissed with a passkey. In Expo Go there is
      // no passkey native module, so locking would trap the user — don't arm it.
      // (Checked via expo-constants, NOT by loading the passkey module, which
      // would itself log a native-module error just by being required.) A dev
      // build / standalone locks normally.
      if (IN_EXPO_GO) return;

      // Same reasoning for a device with no screen lock at all: `/lock` can
      // only be dismissed by a system prompt, and with nothing enrolled there
      // is no prompt to answer. Arming it would lock the user out of their own
      // wallet rather than lock anyone else out of it.
      const level = await LocalAuthentication.getEnrolledLevelAsync().catch(
        () => LocalAuthentication.SecurityLevel.NONE,
      );
      if (cancelled || level === LocalAuthentication.SecurityLevel.NONE) return;

      // Note where we are before the replace throws it away, so unlocking can
      // come back to it instead of dumping the user on the dashboard.
      const lock = () => {
        rememberLockReturn(pathRef.current);
        // A tapped notification waits from here until the wallet is unlocked.
        noteLockDue();
        router.replace('/lock');
      };
      const watcher = createIdleWatcher({ onLock: lock });
      watcher.start();

      // Locking the instant the app is backgrounded makes every app switch a
      // biometric round-trip (brutal while testing, and jarring in real use).
      // Instead: pause the idle watcher while backgrounded and require the
      // unlock only when the app was away longer than a short grace window.
      const BACKGROUND_GRACE_MS = 60_000;
      let backgroundedAt: number | null = null;

      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'background') {
          watcher.stop();
          backgroundedAt = Date.now();
        } else if (state === 'active') {
          const away = backgroundedAt ? Date.now() - backgroundedAt : 0;
          backgroundedAt = null;
          if (away > BACKGROUND_GRACE_MS) {
            lock();
          } else {
            watcher.start();
          }
        }
      });

      cleanup = () => {
        watcher.stop();
        subscription.remove();
      };
    })();

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [router, onLockRoute]);
}
