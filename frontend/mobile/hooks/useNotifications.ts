/**
 * Activity-to-notification bridge.
 *
 * Subscribes to the module-level activity feed store and fires a local
 * notification whenever a *new* incoming transfer (or, optionally, a
 * completed outgoing transaction) appears. "New" is defined as an id that
 * was not present in the previous snapshot — so the initial hydration never
 * triggers a notification, only fresh poll results do.
 *
 * Mount once at the app root alongside the other gate components.
 */

import { useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { movementKey, subscribeActivityFeed, type TxRecord } from '../lib/activityFeed';
import { isDustRecord } from '../lib/dust';
import * as Notifications from 'expo-notifications';
import { useRouter, useSegments } from 'expo-router';

import { isLockDue } from '../lib/lockReturn';
import { fireTransferNotification, routeForNotificationResponse } from '../lib/notifications';
import { rememberNotifiedEvent } from '../lib/notifiedEvents';
import { loadNotifiedMovements, notifiedMovements, saveNotifiedMovements } from '../lib/notifiedMovements';
import { consumePendingRoute, hasPendingRoute, setPendingRoute } from '../lib/pendingRoute';
import { noteBusy } from '../lib/whatsNew';

/**
 * Movements already accounted for. On each new snapshot, anything not in this
 * set is treated as freshly arrived and may trigger a notification.
 *
 * Keyed by movement rather than by row id, because one payment can arrive
 * under two different ids — the contract's transfer event first, the
 * fee-payer's classic Horizon operation once it is indexed. Keyed by id, the
 * second arrival looks like a new payment and notifies about a transfer the
 * user was already told about.
 *
 * Shared with the background check (lib/notifiedMovements.ts), so a payment it
 * announced while the app was closed is not announced again on opening.
 */
const seenIds = notifiedMovements();

/**
 * Whether the very first snapshot has been received. The initial hydration
 * (fetching existing history) must not fire notifications — only subsequent
 * poll updates should.
 */
let initialised = false;

/**
 * The notification whose tap was handled last. On a cold start one tap can be
 * reported twice, by getLastNotificationResponseAsync() and by the listener,
 * and the first keeps reporting it for as long as the app runs.
 */
let handledNotification: string | null = null;

/**
 * Push notifications are native-only.
 *
 * `expo-notifications` throws outright on web rather than degrading —
 * `getLastNotificationResponseAsync` is "not available on web" — and the throw
 * is inside an effect, so it takes the whole screen down behind a red overlay
 * that re-fires on every render. That made `expo start --web` useless, and web
 * is how a screen gets looked at without spending an EAS build.
 *
 * Returning early is the whole fix: there are no notifications to route from
 * on web, so there is nothing for this hook to do there.
 */
const NOTIFICATIONS_SUPPORTED = Platform.OS !== 'web';

/**
 * Process a post-initialisation activity snapshot: mark every unseen movement
 * as seen and fire a transfer notification for non-dust incoming/outgoing rows.
 *
 * Exported for unit tests so the foreground notification path can be verified
 * directly without a React renderer.
 */
export function processNotificationSnapshot(records: TxRecord[], seen: Set<string>): void {
  for (const tx of records) {
    const key = movementKey(tx);
    if (seen.has(key)) continue;
    seen.add(key);

    // Dust payments are still marked as seen so they never fire later,
    // but they must not trigger a notification.
    if (isDustRecord(tx)) continue;

    // Into or out of a pool: the person did it themselves, nobody paid them.
    if (tx.pool) continue;

    if (tx.type === 'received' || tx.type === 'sent') rememberNotifiedEvent(tx.id, key);

    if (tx.type === 'received') {
      void fireTransferNotification({
        type: 'received',
        eventId: tx.id,
      }).catch(() => undefined);
    } else if (tx.type === 'sent') {
      void fireTransferNotification({
        type: 'sent',
        eventId: tx.id,
      }).catch(() => undefined);
    }
    // 'swapped' records are intentionally not notified — they are
    // internal wallet operations, not external transfers.
  }

  // Persist after each judged snapshot, so a reload or a force-quit picks
  // up where this left off rather than starting from nothing.
  void saveNotifiedMovements();
}

export function useNotifications(): void {
  const router = useRouter();
  const segments = useSegments();
  const seenRef = useRef(seenIds);
  const initRef = useRef(initialised);
  // Counts the moments at which a waiting tap may be able to travel.
  const [travelCheck, setTravelCheck] = useState(0);

  // Tapping a notification should open the transaction list. Two paths, and
  // missing either one makes the tap appear to do nothing:
  //
  //   - the app is already running, so a response listener fires;
  //   - the app was killed and the tap launched it, in which case no listener
  //     exists yet and the response is only available from
  //     getLastNotificationResponseAsync().
  //
  // Neither one navigates directly. The tap is usually what foregrounds the
  // app, and the auto-lock treats a return from background as a reason to
  // `replace` to /lock — so a push from here is either overwritten by that
  // replace, or survives only until the unlock sends the user to /dashboard.
  // Both listeners therefore record the destination and let the effect below
  // travel to it once the app is somewhere it can.
  //
  // A tap does not change the route by itself, so it also asks that effect to
  // look again: at once when the app is in front, otherwise when it is back in
  // front. The timer lets every listener for that return run first, the
  // auto-lock's included, so its decision is known by then.
  useEffect(() => {
    if (!NOTIFICATIONS_SUPPORTED) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const checkSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setTravelCheck((n) => n + 1), 0);
    };

    const handleTap = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      if (id === handledNotification) return;
      const route = routeForNotificationResponse(response);
      if (!route) return;
      handledNotification = id;
      setPendingRoute(route);
      noteBusy();
      if (AppState.currentState === 'active') checkSoon();
    };

    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (!cancelled && response) handleTap(response);
    });

    const subscription = Notifications.addNotificationResponseReceivedListener(handleTap);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active' && hasPendingRoute()) checkSoon();
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      subscription.remove();
      appState.remove();
    };
  }, []);

  // Travel to a recorded destination as soon as the app can. Keyed on
  // `segments`, so this runs when the first screen is reached and again the
  // moment the user unlocks, and on `travelCheck` for a tap that changes no
  // route. The destination keeps waiting
  //
  //   - on the splash (no segments), which replaces itself with the first screen;
  //   - on the lock screen, and while the app is on its way there;
  //   - on the offline screen, which leaves by itself and may cover the lock.
  useEffect(() => {
    const screen: string | undefined = segments[0];
    if (!screen || screen === 'lock' || screen === 'offline' || isLockDue()) return;
    const route = consumePendingRoute();
    if (route) router.push(route as never);
  }, [router, segments, travelCheck]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    // Nothing may be judged new until the stored set is back. Subscribing first
    // would hand us the whole history with an empty set to compare it against,
    // which is the flood this exists to prevent.
    void loadNotifiedMovements().then((stored) => {
      if (cancelled) return;
      if (stored) {
        // A stored set means we already know what the user has been told about,
        // so the next snapshot is judged, not swallowed.
        initRef.current = true;
        initialised = true;
      }
      unsubscribe = subscribeActivityFeed(onSnapshot);
    });

    function onSnapshot(records: TxRecord[]) {
      if (!initRef.current) {
        // Fresh install. Seed from the first snapshot that actually carries
        // something: an empty one says nothing about what the user has seen,
        // and treating it as the seed is what let the history through.
        if (records.length === 0) return;
        for (const r of records) seenRef.current.add(movementKey(r));
        initRef.current = true;
        // Write through to the module-level flag as well. `useRef` copied the
        // value at first render, so without this the hook re-seeds on every
        // remount — and a transfer landing during one would be swallowed.
        initialised = true;
        void saveNotifiedMovements();
        return;
      }

      processNotificationSnapshot(records, seenRef.current);
    }

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);
}
