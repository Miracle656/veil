import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useGlobalSearchParams, usePathname, useRouter, useSegments } from 'expo-router';

import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as LocalAuthentication from 'expo-local-authentication';

import { createIdleWatcher } from '../lib/appLock';
import { armCover, coverAway, coverBack, coverOff } from '../lib/cover';
import {
  hrefOf,
  noteAppBack,
  noteAppLeft,
  noteLockDue,
  noteLockShown,
  rememberLockReturn,
} from '../lib/lockReturn';
import { onUnder } from '../lib/nativeCover';
import { hasStoredWallet } from '../lib/walletStore';

/** True in Expo Go, where native passkeys don't exist. */
const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/**
 * Locks the wallet after inactivity or when the app is backgrounded, so a lost
 * or borrowed phone doesn't expose funds.
 *
 * The countdown lives in `lib/appLock.ts`; this hook wires it to React Native's
 * `AppState` and expo-router. An idle time, or more than a minute in the
 * background, routes to `/lock`, which asks for the phone's lock and then returns
 * to the screen it covered (lib/lockReturn.ts). It re-arms itself off the current
 * route so it never fights the lock screen it just pushed. The start of the app
 * is not its business: components/StartGate.tsx has asked by then.
 *
 * The lock only arms once a wallet exists, on either network, and it arms in the
 * same sitting in which that wallet was made. Before then there is nothing to
 * protect, and somebody setting up their first wallet must never be sent there.
 *
 * Mount once at the app root (alongside the connectivity gate in `_layout.tsx`).
 */
export function useInactivityLock(): void {
  const router = useRouter();
  const segments = useSegments();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const onLockRoute = segments[0] === 'lock';

  // Held in a ref rather than read through the effect's closure: the effect
  // owns the idle countdown, and restarting that on every navigation would
  // reset the timer each time the user moved between screens.
  const here = hrefOf(
    pathname,
    params,
    segments.map((segment) => segment.replace(/^\[|\]$/g, '')),
  );
  const hereRef = useRef(here);
  useEffect(() => {
    hereRef.current = here;
  }, [here]);

  // Looked up again on every screen, because a wallet can be made or removed in
  // the middle of a sitting. Reading it does not touch the countdown.
  const [hasWallet, setHasWallet] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void hasStoredWallet()
      .catch(() => true)
      .then((found) => {
        if (cancelled) return;
        setHasWallet(found);
        armCover(found);
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  useEffect(() => {
    // Already locked — don't re-arm on top of the lock screen.
    if (onLockRoute) {
      noteLockShown();
      return;
    }
    if (!hasWallet) return; // no wallet → never lock

    // Leaving the app covers the money at once, lock or no lock on the phone, so it
    // is covered in the list of recent apps and in the first moment after coming
    // back. A lock that is due by then keeps the cover until /lock takes it over.
    let lockIsComing = false;
    const covering = AppState.addEventListener('change', (state) => {
      if (state === 'background') coverAway();
      else if (state === 'active') {
        setTimeout(() => {
          if (!lockIsComing) coverOff();
        }, 0);
      }
    });

    // The cover is up as well while something of the phone lies over the app, such as
    // the list of recent apps. The module says when that begins and ends.
    const under = onUnder((is) => {
      if (is) coverAway();
      else if (!lockIsComing && AppState.currentState === 'active') coverBack();
    });

    let cancelled = false;
    let cleanup: (() => void) | undefined;

    (async () => {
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
        rememberLockReturn(hereRef.current);
        // A tapped notification waits from here until the wallet is unlocked.
        noteLockDue();
        lockIsComing = true;
        coverAway();
        router.replace('/lock');
      };
      const watcher = createIdleWatcher({ onLock: lock });
      watcher.start();

      // Locking the instant the app is backgrounded makes every app switch a
      // biometric round-trip (brutal while testing, and jarring in real use).
      // Instead: pause the idle watcher while backgrounded and require the
      // unlock only when the app was away longer than a short grace window
      // (BACKGROUND_GRACE_MS in lib/lockReturn.ts).
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'background') {
          watcher.stop();
          noteAppLeft();
        } else if (state === 'active') {
          if (noteAppBack()) {
            lock();
          } else {
            watcher.start();
          }
        }
      });

      cleanup = () => {
        watcher.stop();
        subscription.remove();
        noteAppBack();
      };
    })();

    return () => {
      cancelled = true;
      covering.remove();
      under();
      cleanup?.();
    };
  }, [router, onLockRoute, hasWallet]);
}
