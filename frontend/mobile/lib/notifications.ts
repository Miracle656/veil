/**
 * Local notification service for Veil mobile.
 *
 * Fires local notifications when the activity feed detects a new incoming
 * transfer (or, optionally, a completed outgoing transaction).
 *
 * A notification never shows an amount, an asset, an address or a name. That
 * holds for everybody, on a locked and on an unlocked phone, and no setting
 * changes it. It says what kind of event happened; the details are in the app,
 * where tapping the notification leads: to the transaction, or to the list when
 * the transaction is not among the rows the history screen loads.
 *
 * The Veil drape mark is configured as the notification icon in app.config.ts
 * (expo-notifications plugin). Remote push is layered on top in
 * `lib/pushToken.ts` (#1273), off unless the build switches it on, and never
 * replaces these: a user who refuses push keeps every local notification.
 * Whatever is sent keeps to the same generic-content boundary.
 *
 * Requires a new dev build — notification permissions and the icon cannot be
 * added over the air.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { whilePhoneAsks } from './cover';
import { cardRoute } from './deepLinks';
import { notHereRoute } from './notInApp';
import { getNotificationCategory, getNotifIncoming, getNotifOutgoing, hydrateNotifPrefs } from './notificationPrefs';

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

  const result = (await whilePhoneAsks(() => Notifications.requestPermissionsAsync())) as { granted?: boolean };
  return !!result.granted;
}

/** Whether the phone lets Veil notify at all. It only looks, and asks nobody. Null when it cannot be read. */
export async function phoneLetsNotify(): Promise<boolean | null> {
  if (Platform.OS === 'web') return null;
  try {
    return !!((await Notifications.getPermissionsAsync()) as { granted?: boolean }).granted;
  } catch {
    return null;
  }
}

/** Set once the app has asked by itself. */
const ASKED_KEY = 'veil_asked_notifications';

/** Set at the first start of this version, whatever it found. */
const LOOKED_KEY = 'veil_old_notification_answer';
/** Set when the first screens were seen: before this version that was when the app asked. */
const SEEN_WELCOME_KEY = 'veil_seen_welcome';

/**
 * Versions before this one asked when the app was first opened, and did not write it
 * down. Whoever used one of them has answered: they are not asked again. Called at
 * each start, and looks at the first only, when a new install has seen nothing yet.
 */
export async function keepOldNotificationAnswer(): Promise<void> {
  try {
    if (await AsyncStorage.getItem(LOOKED_KEY)) return;
    if (await AsyncStorage.getItem(SEEN_WELCOME_KEY)) await AsyncStorage.setItem(ASKED_KEY, '1');
    await AsyncStorage.setItem(LOOKED_KEY, '1');
  } catch {
    // Storage would not answer. The next start looks again.
  }
}

/**
 * The same question when nobody pressed anything: once for each install. Android
 * would let the app ask a second time, over whatever a link has just opened, but
 * a no is an answer. Settings asks again when a switch is used.
 *
 * The app keeps this itself, because Android 13 and later already say "denied"
 * on a phone where nobody was asked.
 */
export async function askForNotificationsOnce(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  const existing = (await Notifications.getPermissionsAsync()) as { granted?: boolean };
  if (existing.granted) return true;
  if (await AsyncStorage.getItem(ASKED_KEY).catch(() => null)) return false;
  await AsyncStorage.setItem(ASKED_KEY, '1').catch(() => undefined);
  return requestNotificationPermissions();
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

// ── Private-payload boundary ─────────────────────────────────────────────────

/**
 * Notification bodies are deliberately limited to generic copy. A strict
 * allowlist also rejects names and any future dynamic text that does not match
 * one of these messages.
 */
const SAFE_NOTIFICATION_BODIES = new Set([
  'A payment arrived.',
  'A payment was sent.',
  'A transaction was confirmed.',
  'The bank was told to pay. Look at the messages of your bank.',
  'The naira are in the account.',
  'Your USDC is being sent back.',
  'Your USDC was sent back.',
  'It did not go through. Look how it stands.',
  'It is sent to the phone.',
  'It did not go through. Your payment is being sent back.',
  'It did not go through. Your payment was sent back.',
]);

export function assertSafePushBody(body: string): string {
  const containsPrivateShape =
    /\b[GC][A-Z2-7]{55}\b/.test(body) ||
    /\b[0-9a-f]{64}\b/i.test(body) ||
    /(?<!\d)\d{11}(?!\d)/.test(body) ||
    /\b\d+(?:,\d{3})*(?:\.\d+)\b/.test(body);

  if (containsPrivateShape || !SAFE_NOTIFICATION_BODIES.has(body)) {
    throw new Error(
      'Refusing to send a notification body containing private or unapproved content.'
    );
  }

  return body;
}

function buildBody(type: 'received' | 'sent' | 'confirmed'): string {
  switch (type) {
    case 'received':
      return 'A payment arrived.';
    case 'sent':
      return 'A payment was sent.';
    case 'confirmed':
      return 'A transaction was confirmed.';
  }
}

// ── Notification scheduling ──────────────────────────────────────────────────

/**
 * Whether an activity record id may travel in a notification: a short plain
 * id, and not an address, a transaction hash or an 11-digit number.
 */
function isSafeEventId(eventId: unknown): eventId is string {
  return (
    typeof eventId === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/.test(eventId) &&
    !/^[GC][A-Z2-7]{55}$/.test(eventId) &&
    !/^[0-9a-f]{64}$/i.test(eventId) &&
    !/^\d{11}$/.test(eventId)
  );
}

/**
 * Fire a generic local notification for a new transfer. The details are looked
 * up on the phone after the user opens the app.
 *
 * No-op when the relevant preference is disabled. Rejects when the id is not
 * one a notification may carry, so callers handle the rejection.
 */
export async function fireTransferNotification(params: {
  type: 'received' | 'sent' | 'confirmed';
  /** Local activity record id, used to look up details after the app opens. */
  eventId: string;
}): Promise<void> {
  if (!isSafeEventId(params.eventId)) {
    throw new Error('Refusing to send a notification without a safe activity event id.');
  }

  await hydrateNotifPrefs();

  const pref = params.type === 'received' ? getNotifIncoming() : getNotifOutgoing();
  if (!pref) return;

  const title =
    params.type === 'received'
      ? 'Payment received'
      : params.type === 'sent'
        ? 'Payment sent'
        : 'Transaction confirmed';

  const body = assertSafePushBody(buildBody(params.type));

  await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      // The Veil drape mark is configured as the Android small icon in
      // app.config.ts; iOS uses the app icon automatically.
      sound: false,
      // Carried so that a tap can open the transaction, when the history screen
      // finds it. Only the kind of event and the record's id: never the amount,
      // the address or the hash.
      data: {
        route: NOTIFICATION_ROUTE,
        eventType: params.type,
        eventId: params.eventId,
      },
    },
    trigger: atOnce(),
  });
}

/**
 * Android carries the channel on the TRIGGER, not the content, and a null
 * trigger cannot name one — so it would land on the default channel at
 * DEFAULT importance and never appear as a banner. A one-second interval is
 * the shortest trigger that can name a channel; iOS ignores channelId and
 * treats a null trigger as immediate.
 */
const atOnce = (): Notifications.NotificationTriggerInput =>
  Platform.OS === 'android' ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: 'transfers' } : null;

/** What a notification says about a cash-out: no amount, no name, no bank. */
export type CashOutNews = 'sent' | 'paid' | 'returning' | 'returned' | 'failed';
const CASH_OUT_NEWS: Record<CashOutNews, string> = {
  sent: 'The bank was told to pay. Look at the messages of your bank.',
  paid: 'The naira are in the account.',
  returning: 'Your USDC is being sent back.',
  returned: 'Your USDC was sent back.',
  failed: 'It did not go through. Look how it stands.',
};

/** Tells how a cash-out went on while the app was closed. `route`: where it can be seen. No-op when the person switched Money off. */
export async function fireCashOutNotification(news: CashOutNews, route: '/cash-out' | typeof NOTIFICATION_ROUTE): Promise<void> {
  await hydrateNotifPrefs();
  if (!getNotificationCategory('activity')) return;
  await Notifications.scheduleNotificationAsync({
    content: { title: 'Your cash-out', body: assertSafePushBody(CASH_OUT_NEWS[news]), sound: false, data: { route } },
    trigger: atOnce(),
  });
}

/** What a notification says about airtime: no amount, no number. */
export type TopUpNews = 'done' | 'returning' | 'returned' | 'failed';
const TOP_UP_NEWS: Record<TopUpNews, string> = {
  done: 'It is sent to the phone.',
  returning: 'It did not go through. Your payment is being sent back.',
  returned: 'It did not go through. Your payment was sent back.',
  failed: 'It did not go through. Look how it stands.',
};

/** Tells how a top-up went on while the app was closed. No-op when the person switched Money off. */
export async function fireTopUpNotification(news: TopUpNews): Promise<void> {
  await hydrateNotifPrefs();
  if (!getNotificationCategory('activity')) return;
  await Notifications.scheduleNotificationAsync({
    content: { title: 'Your airtime', body: assertSafePushBody(TOP_UP_NEWS[news]), sound: false, data: { route: NOTIFICATION_ROUTE } },
    trigger: atOnce(),
  });
}

/** Where a tapped transfer notification should land. */
export const NOTIFICATION_ROUTE = '/transactions';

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
  const payload = data as { route?: unknown; eventType?: unknown; eventId?: unknown };
  const route = payload.route;
  if (typeof route !== 'string' || !route.startsWith('/')) return null;
  if (route !== NOTIFICATION_ROUTE) return notHereRoute(route) ?? cardRoute(route) ?? route;

  // Without a usable id there is no single transaction to open, so the tap
  // leads to the list.
  if (
    !isSafeEventId(payload.eventId) ||
    !['received', 'sent', 'confirmed'].includes(String(payload.eventType))
  ) {
    return route;
  }

  return `${route}?eventId=${encodeURIComponent(payload.eventId)}&eventType=${String(payload.eventType)}`;
}
