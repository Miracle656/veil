/**
 * Every notification text of the app, in one place.
 *
 * A notification never shows an amount, an asset, an address, a name or a bank
 * detail. It holds for everybody, on a locked and on an unlocked phone, so no
 * setting appears in this file.
 *
 * The first test lists the files that post a notification. When a new one is
 * added it fails: add the file to the list, and its texts to the tests below.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { Keypair } from '@stellar/stellar-sdk';

const mockSchedule = jest.fn();

jest.mock('expo-notifications', () => ({
  scheduleNotificationAsync: (...args: unknown[]) => mockSchedule(...args),
  getPermissionsAsync: async () => ({ granted: true }),
  setNotificationChannelAsync: async () => null,
  AndroidImportance: { DEFAULT: 3, HIGH: 4 },
  SchedulableTriggerInputTypes: { DATE: 'date', TIME_INTERVAL: 'timeInterval' },
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSegments: () => ['dashboard'],
}));
jest.mock('../lib/notificationPrefs', () => ({
  hydrateNotifPrefs: async () => undefined,
  getNotifIncoming: () => true,
  getNotifOutgoing: () => true,
}));
jest.mock('../lib/activityFeed', () => ({
  movementKey: (r: { id: string }) => r.id,
  subscribeActivityFeed: () => () => undefined,
}));

import { processNotificationSnapshot } from '../hooks/useNotifications';
import type { TxRecord } from '../lib/activityFeed';
import { fireTransferNotification } from '../lib/notifications';
import { scheduleSeasonalGreetings } from '../lib/seasonalGreetings';

type Content = {
  title: string;
  body: string;
  subtitle?: string;
  sound: boolean;
  data?: Record<string, unknown>;
};

const APP_ROOT = join(__dirname, '..');
/** The folders with code that ships in the app. index.js is read as well. */
const SOURCE_FOLDERS = [
  'app',
  'components',
  'hooks',
  'lib',
  'modules',
  'plugins',
  'shims',
  'store',
  'theme',
];
/** Dependencies and build output, which a native module can have inside it. */
const NOT_SOURCE = /^(?:__tests__|node_modules|build|target|\..*)$/;
/** Through expo-notifications, or straight from Android or iOS code. */
const POSTS_A_NOTIFICATION =
  /\b(?:scheduleNotificationAsync|presentNotificationAsync|NotificationCompat|NotificationManager(?:Compat)?|UNMutableNotificationContent)\b/;

/** What a notification may not contain, with a name for the failure message. */
const NOT_ALLOWED: [string, RegExp][] = [
  ['a digit', /\d/],
  ['a currency sign', /[$€£₦¥]/],
  ['an asset code, a currency code or an address', /\b[A-Z][A-Z0-9]{2,}\b/],
  ['a shortened address', /…|\.\.\./],
  ['an empty value', /undefined|null|NaN/],
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return NOT_SOURCE.test(entry.name) ? [] : sourceFiles(path);
    return /\.(?:ts|tsx|js|kt|java|swift|m|mm)$/.test(entry.name) ? [path] : [];
  });
}

/** What was handed to the phone so far, in order. */
function posted(): Content[] {
  return mockSchedule.mock.calls.map(([request]) => (request as { content: Content }).content);
}

function problemsIn(text: string): string[] {
  return NOT_ALLOWED.filter(([, shape]) => shape.test(text)).map(([name]) => `${name}: ${text}`);
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mockSchedule.mockReset().mockResolvedValue('id');
});

it('knows every file that posts a notification', () => {
  const senders = [
    join(APP_ROOT, 'index.js'),
    ...SOURCE_FOLDERS.flatMap((dir) => sourceFiles(join(APP_ROOT, dir))),
  ]
    .filter((file) => POSTS_A_NOTIFICATION.test(readFileSync(file, 'utf8')))
    .map((file) => relative(APP_ROOT, file).split(sep).join('/'))
    .sort();

  expect(senders).toEqual(['lib/notifications.ts', 'lib/seasonalGreetings.ts']);
});

it('says only what kind of transfer it was', async () => {
  await fireTransferNotification({ type: 'received', eventId: 'op-1' });
  await fireTransferNotification({ type: 'sent', eventId: 'op-2' });
  await fireTransferNotification({ type: 'confirmed', eventId: 'op-3' });

  expect(posted().map(({ title, body }) => [title, body])).toEqual([
    ['Payment received', 'A payment arrived.'],
    ['Payment sent', 'A payment was sent.'],
    ['Transaction confirmed', 'A transaction was confirmed.'],
  ]);
  for (const { title, body } of posted()) {
    expect(problemsIn(title)).toEqual([]);
    expect(problemsIn(body)).toEqual([]);
  }
});

it('leaves everything about the payment out, in the text and in the data', async () => {
  const counterparty = Keypair.random().publicKey();
  const payment = {
    amount: '1,234.5678',
    asset: 'USDC',
    counterparty,
    timestamp: 1_760_000_000,
    hash: 'ab'.repeat(32),
    memo: 'Rent for Ada',
    isDust: false,
  };
  const records: TxRecord[] = [
    { ...payment, id: 'op-in', type: 'received' },
    { ...payment, id: 'op-out', type: 'sent' },
  ];

  processNotificationSnapshot(records, new Set<string>());
  await settle();

  expect(posted()).toEqual([
    {
      title: 'Payment received',
      body: 'A payment arrived.',
      sound: false,
      data: { route: '/transactions', eventType: 'received', eventId: 'op-in' },
    },
    {
      title: 'Payment sent',
      body: 'A payment was sent.',
      sound: false,
      data: { route: '/transactions', eventType: 'sent', eventId: 'op-out' },
    },
  ]);
  const everything = JSON.stringify(posted());
  for (const detail of [
    payment.amount,
    payment.asset,
    payment.hash,
    payment.memo,
    counterparty,
    counterparty.slice(0, 6),
    counterparty.slice(-6),
  ]) {
    expect(everything).not.toContain(detail);
  }
});

it('greets without anything about the person or their money', async () => {
  await scheduleSeasonalGreetings(new Date(2026, 10, 30, 12));

  expect(posted()).toHaveLength(2);
  for (const content of posted()) {
    expect(Object.keys(content).sort()).toEqual(['body', 'sound', 'title']);
    // The year that begins is the one number a greeting may hold.
    expect(problemsIn(content.title)).toEqual([]);
    expect(problemsIn(content.body.replace('2027', ''))).toEqual([]);
  }
});
