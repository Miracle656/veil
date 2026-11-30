/**
 * Local notification service for Veil mobile.
 *
 * Fires local notifications when the activity feed detects a new incoming
 * transfer (or, optionally, a completed outgoing transaction). Notifications
 * respect the wallet's lock state and hidden-amounts toggle: when either is
 * active, the notification body never reveals the amount.
 *
 * The Veil drape mark is configured as the notification icon in app.config.ts
 * (expo-notifications plugin). Remote push is layered on top in
 * `lib/pushToken.ts` (#1273) and never replaces these: a user who refuses push
 * keeps every local notification.
 *
 * Requires a new dev build — notification permissions and the icon cannot be
 * added over the air.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { getHiddenAmounts } from './hiddenAmounts';
import { getNotifIncoming, getNotifOutgoing, hydrateNotifPrefs } from './notificationPrefs';

// ── Lock-state tracking ──────────────────────────────────────────────────────

/**
 * Module-level lock flag. Updated by the root layout whenever the route
 * changes to/from the lock screen. When `true`, every notification suppresses
 * the amount so a shoulder-surfing bystander learns *something* arrived but
 * not *how much*.
 */
let _isAppLocked = false;

/** Called by the root layout when the route transitions to the lock screen. */
export function setAppLocked(locked: boolean): void {
  _isAppLocked = locked;
}

/** Whether the wallet is currently on the lock screen. */
export function isAppLocked(): boolean {
  return _isAppLocked;
}

// ── Permission handling ──────────────────────────────────────────────────────

/**
 * Request notification permissions. Idempotent — returns the existing grant
 * if already authorised. The permission prompt is shown only once per install;
 * subsequent calls resolve immediately.
 *
 * Returns `true` when notifications are authorised (foreground or alert level).
 */
export async function requestNotificationPermissions(): Promise<boolean> {
  // `expo-notifications` throws on web rather than reporting "denied", and a
  // throw here is indistinguishable from a refusal to anyone reading the
  // result. There is no permission to grant on web, so the honest answer is
  // no — see `NOTIFICATIONS_SUPPORTED` in hooks/useNotifications.ts.
  if (Platform.OS === 'web') return false;

  const existing = (await Notifications.getPermissionsAsync()) as { granted?: boolean };
  if (existing.granted) return true;

  const result = (await Notifications.requestPermissionsAsync()) as { granted?: boolean };
  return !!result.granted;
}

// ── Foreground presentation ──────────────────────────────────────────────────

/**
 * Configure how notifications appear when the app is in the foreground.
 * The default Expo handler replaces the current screen with the notification
 * content, which is wrong for an activity-feed notification — we just want a
 * banner.
 */
export async function configureNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;

  // Android 8+ takes importance from the CHANNEL, not from the notification.
  // Without one declared, expo-notifications lands on a default channel at
  // DEFAULT importance, which files the notification quietly into the shade —
  // it never becomes the heads-up banner that slides down over whatever the
  // user is looking at. For "you were just paid", the banner is the point.
  //
  // Creating a channel that already exists is a no-op, so this is safe on every
  // launch. Note the importance of an EXISTING channel cannot be raised from
  // code — Android reserves that for the user — so a device that already
  // installed a build without this keeps the quiet channel until the app is
  // reinstalled or the user changes it in system settings.
  await Notifications.setNotificationChannelAsync('transfers', {
    name: 'Transfers',
    description: 'Payments arriving in and leaving your wallet',
    importance: Notifications.AndroidImportance.HIGH,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    sound: null,
    vibrationPattern: [0, 200],
    enableVibrate: true,
  });
}

export function configureNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      // shouldShowAlert was the old name for the two flags below. Expo warns on
      // it now and it carried no extra meaning, so it is simply gone.
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

// ── Amount masking helper ────────────────────────────────────────────────────

/**
 * Build the notification body text, hiding the amount when the wallet is
 * locked or the user has hidden amounts turned on.
 */
function buildBody(
  type: 'received' | 'sent' | 'confirmed',
  amount: string,
  asset: string,
  forceHide = false,
): string {
  const hideAmount = forceHide || _isAppLocked || getHiddenAmounts();

  if (hideAmount) {
    switch (type) {
      case 'received':
        return 'You received a payment.';
      case 'sent':
        return 'Your payment was sent.';
      case 'confirmed':
        return 'A transaction confirmed.';
    }
  }

  switch (type) {
    case 'received':
      return `Received ${amount} ${asset}`;
    case 'sent':
      return `Sent ${amount} ${asset}`;
    case 'confirmed':
      return `${amount} ${asset} confirmed`;
  }
}

/**
 * How the counterparty relates to the user, for this kind of transfer.
 *
 * A sent payment showed "Payment sent — From GB3JS2…", which names the
 * recipient as the sender. On a notification that is the only context there
 * is, so it reads as money arriving from an address the user does not
 * recognise — the opposite of what happened.
 */
export function counterpartyPreposition(type: 'received' | 'sent' | 'confirmed'): string {
  return type === 'received' ? 'From' : 'To';
}

/** Middle-truncate an address so both ends stay checkable. */
export function shortenAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-6)}` : address;
}

// ── Notification scheduling ──────────────────────────────────────────────────

/**
 * Fire a local notification for a new transfer. Respects the lock state,
 * hidden-amounts toggle, and per-type notification preferences.
 *
 * No-op when the relevant preference is disabled.
 */
export async function fireTransferNotification(params: {
  type: 'received' | 'sent' | 'confirmed';
  amount: string;
  asset: string;
  counterparty?: string;
  /** Activity-feed record id, so a tap can open the right place. */
  txId?: string;
  /** Stellar transaction hash, for a future per-transaction screen. */
  hash?: string;
  /**
   * Treat the wallet as locked for this one notification. The background check
   * passes it: the app is closed, so the lock flag the layout keeps is stale.
   */
  hideAmount?: boolean;
}): Promise<void> {
  await hydrateNotifPrefs();

  const pref = params.type === 'received' ? getNotifIncoming() : getNotifOutgoing();
  if (!pref) return;

  const title =
    params.type === 'received'
      ? 'Payment received'
      : params.type === 'sent'
        ? 'Payment sent'
        : 'Transaction confirmed';

  const body = buildBody(params.type, params.amount, params.asset, params.hideAmount);

  const counterparty = params.counterparty;
  const subtitle =
    counterparty && !_isAppLocked && !params.hideAmount
      ? `${counterpartyPreposition(params.type)} ${shortenAddress(counterparty)}`
      : undefined;

  await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      subtitle,
      // The Veil drape mark is configured as the Android small icon in
      // app.config.ts; iOS uses the app icon automatically.
      sound: false,
      // Carried so tapping the notification can open the transaction rather
      // than dumping the user on whatever screen they last had open. Without
      // this the tap is indistinguishable from opening the app normally.
      data: {
        route: NOTIFICATION_ROUTE,
        txId: params.txId,
        hash: params.hash,
        type: params.type,
      },
    },
    // Android carries the channel on the TRIGGER, not the content, and a null
    // trigger cannot name one — so it would land on the default channel at
    // DEFAULT importance and never appear as a banner. A one-second interval is
    // the shortest trigger that can name a channel; iOS ignores channelId and
    // treats a null trigger as immediate.
    trigger:
      Platform.OS === 'android'
        ? {
            type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
            seconds: 1,
            channelId: 'transfers',
          }
        : null,
  });
}

/** Where a tapped transfer notification should land. */
export const NOTIFICATION_ROUTE = '/transactions';

/** Where a tapped backstop maturity notification should land. */
export const BACKSTOP_NOTIFICATION_ROUTE = '/(tabs)/earn';

function backstopNotificationStorageKey(poolId: string, availableAt: number): string {
  return `veil_backstop_notif:${poolId}:${availableAt}`;
}

/**
 * Schedule a local notification for the moment a Blend backstop withdrawal
 * queue matures, using the contract's `availableAt` (`Q4W.exp`) unix timestamp.
 *
 * Registers the Android channel lazily here rather than in
 * `configureNotificationChannel()` so Android users never see an unused
 * "Backstop withdrawals" channel before a screen actually schedules one.
 * The body intentionally omits balances so it is safe on a locked screen.
 * Returns the scheduled notification id, or `null` on web or if the maturity
 * timestamp has already passed.
 */
export async function scheduleBackstopMaturityNotification(params: {
  poolId: string;
  poolName: string;
  availableAt: number;
  nowSeconds?: number;
}): Promise<string | null> {
  if (Platform.OS === 'web') return null;

  const now = params.nowSeconds ?? Math.floor(Date.now() / 1_000);
  if (params.availableAt <= now) return null;

  const key = backstopNotificationStorageKey(params.poolId, params.availableAt);
  const existing = await AsyncStorage.getItem(key).catch(() => null);
  if (existing) return existing;

  if (Platform.OS === 'android' && typeof Notifications.setNotificationChannelAsync === 'function') {
    await Notifications.setNotificationChannelAsync('backstop', {
      name: 'Backstop withdrawals',
      description: 'Alerts when a Blend backstop withdrawal queue matures',
      importance: Notifications.AndroidImportance.HIGH,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      sound: null,
      vibrationPattern: [0, 200],
      enableVibrate: true,
    });
  }

  const id = await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Backstop withdrawal ready',
      body: `Your ${params.poolName} backstop withdrawal is available to withdraw or return to the backstop.`,
      sound: false,
      data: {
        route: BACKSTOP_NOTIFICATION_ROUTE,
        type: 'backstop-matured',
        poolId: params.poolId,
        availableAt: params.availableAt,
      },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(params.availableAt * 1_000),
      ...(Platform.OS === 'android' ? { channelId: 'backstop' } : {}),
    },
  });

  await AsyncStorage.setItem(key, id).catch(() => {});
  return id;
}

/**
 * Cancel a previously scheduled backstop maturity notification — called when
 * the user cancels their queued withdrawal (`cancel_withdrawal()`) or claims it.
 */
export async function cancelBackstopMaturityNotification(
  poolId: string,
  availableAt: number,
): Promise<void> {
  if (Platform.OS === 'web') return;

  const key = backstopNotificationStorageKey(poolId, availableAt);
  const id = await AsyncStorage.getItem(key).catch(() => null);
  if (!id) return;

  try {
    await Notifications.cancelScheduledNotificationAsync(id);
  } catch {
    // Best-effort cancellation; clear the stored id either way.
  }
  await AsyncStorage.removeItem(key).catch(() => {});
}

/**
 * The route a notification response should open, or null when it carries none.
 *
 * Kept pure and exported so the routing rule is testable without Expo's
 * notification runtime: the tap path is impossible to exercise in a unit test
 * otherwise, and it is the half most likely to silently do nothing.
 */
export function routeForNotificationResponse(response: unknown): string | null {
  const data = (response as { notification?: { request?: { content?: { data?: unknown } } } })
    ?.notification?.request?.content?.data;
  if (!data || typeof data !== 'object') return null;
  const route = (data as { route?: unknown }).route;
  return typeof route === 'string' && route.startsWith('/') ? route : null;
}
