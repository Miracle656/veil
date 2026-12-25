import { useEffect, useRef } from 'react';
import { useRouter, useSegments } from 'expo-router';

import { useConnectivity } from '../lib/connectivity';
import { mayCoverApp, noteConnection } from '../lib/offlineScreen';

/**
 * Pushes the offline screen when connectivity drops and pops it again when it
 * returns, so the route the user was on is preserved underneath. Rendered as a
 * sibling of the navigator rather than around it, so it can use the router.
 */
export function ConnectivityGate() {
  const { isOnline } = useConnectivity();
  const router = useRouter();
  const segments = useSegments();

  // Shown once for each loss of the connection.
  const pushedRef = useRef(false);
  const screen: string | undefined = segments[0];
  const isOnOfflineRoute = screen === 'offline';

  useEffect(() => {
    noteConnection(isOnline);
  }, [isOnline]);

  useEffect(() => {
    if (!isOnline) {
      // Not over the entry route, which replaces itself with the first screen
      // and would replace this one instead; and not over the lock.
      if (!screen || screen === 'lock') return;
      if (!isOnOfflineRoute && !pushedRef.current && mayCoverApp()) {
        pushedRef.current = true;
        router.push('/offline');
      }
      return;
    }

    pushedRef.current = false;
    // Leave whenever the screen is showing, not only when this gate pushed it.
    // This is the only place that leaves it when the connection is back: the
    // screen's own "Try again" just asks for the check.
    if (isOnOfflineRoute) {
      if (router.canGoBack()) router.back();
      else router.replace('/');
    }
  }, [isOnOfflineRoute, isOnline, router, screen]);

  return null;
}
