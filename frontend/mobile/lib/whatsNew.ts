/**
 * What's new: which cards there are, and whether they may be shown now.
 *
 * This file is the rules only. A screen reads them through hooks/useWhatsNew.ts
 * and decides how the cards look.
 *
 * The rules, in one place ({@link whatsNewReason}):
 *
 *   - after the lock and after the opening screen, on Home, never before;
 *   - never when something brought the person here: a link, a notification, a
 *     claim, a payment, or any other screen they have already gone to;
 *   - never to somebody new, who is shown how to be paid instead (lib/firstTour.ts):
 *     to them it comes with the next release;
 *   - once for each release, however it ended;
 *   - at any time when somebody asks for it in Settings.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { AccessibilityInfo } from 'react-native';

import { isLocked, subscribeToLock } from './lockReturn';
import { hasPendingRoute } from './pendingRoute';

export type WhatsNewCard = {
  id: 'mode-switch' | 'perps' | 'yield' | 'deposit-addresses' | 'agent-limits';
  /** Two lines, as they are set. */
  title: string;
  /** What it is, in a sentence or two. */
  sentence: string;
  /** The colour of the card. */
  on: 'gold' | 'ink' | 'teal' | 'sand' | 'lilac';
  /** Where "Try it" goes. */
  route: string;
  /** Whether this version of the app has it. */
  ready: boolean;
};

export type WhatsNewRelease = { id: string; cards: readonly WhatsNewCard[] };

/** More than this and nobody reads the last one. */
export const MAX_CARDS = 5;

/**
 * This release. The id is written by hand and changes only when there is news.
 * It is not the build number: a small repair must not show the same cards again.
 */
export const WHATS_NEW: WhatsNewRelease = {
  id: '2026-12-defi',
  cards: [
    {
      id: 'mode-switch',
      title: 'One wallet,\ntwo views',
      sentence: 'Nothing moves and nothing is locked. Switch back any time.',
      on: 'gold',
      route: '/dashboard',
      ready: true,
    },
    {
      id: 'perps',
      title: 'Long or short,\nup to 10x',
      sentence: 'Where the black begins, your money is gone. You see it before you press.',
      on: 'ink',
      route: '/dashboard?tool=perps',
      ready: true,
    },
    {
      id: 'yield',
      title: 'Lend dollars,\nearn interest',
      sentence: 'Three places, side by side. Take your dollars out when you want them.',
      on: 'teal',
      route: '/dashboard?tool=yield',
      ready: true,
    },
    {
      id: 'deposit-addresses',
      title: 'See who\nhas paid you',
      sentence: 'Give each person their own deposit address. It is yours, with their name on it.',
      on: 'sand',
      route: '/receive?card=who',
      ready: true,
    },
    {
      id: 'agent-limits',
      title: 'An agent with\na limit',
      sentence: 'It pays only the shops you approve. Your wallet refuses the rest.',
      on: 'lilac',
      route: '/dashboard?tool=agent-limits',
      ready: true,
    },
  ],
};

/** The cards of things that work in this version, in order. */
export function readyCards(release: WhatsNewRelease = WHATS_NEW): WhatsNewCard[] {
  return release.cards.filter((card) => card.ready);
}

// ── Seen or not ──────────────────────────────────────────────────────────────

/** Holds the id of the last release whose cards were shown. */
export const WHATS_NEW_SEEN_KEY = 'veil_whats_new_seen';

/** The same, for this sitting. It also stands in when the phone cannot store it. */
let seenNow: string | null = null;

export async function hasSeenWhatsNew(id: string = WHATS_NEW.id): Promise<boolean> {
  if (seenNow === id) return true;
  // Not readable counts as seen. The other way round it would come every day.
  return (await AsyncStorage.getItem(WHATS_NEW_SEEN_KEY).catch(() => id)) === id;
}

export async function markWhatsNewSeen(id: string = WHATS_NEW.id): Promise<void> {
  seenNow = id;
  await AsyncStorage.setItem(WHATS_NEW_SEEN_KEY, id).catch(() => undefined);
}

// ── Whether it may be shown ──────────────────────────────────────────────────

/** What matters about the moment, for {@link whatsNewReason}. */
export type Moment = {
  /** Somebody pressed "What's new" in Settings. */
  asked: boolean;
  /** The wallet is behind the lock, or about to be. */
  locked: boolean;
  /** The opening screen is still over the app. */
  opening: boolean;
  /** The screen that is showing. */
  path: string;
  /** This visit already has a purpose: see {@link noteBusy}. */
  busy: boolean;
  /** A link or a notification is waiting to be opened. */
  waiting: boolean;
  /** The phone's question about notifications may be on screen. */
  askingPermission: boolean;
  /** This release has been shown before. */
  seen: boolean;
  /** The first tour is over. */
  toured: boolean;
  /** How many cards there are to show. */
  cards: number;
};

export type WhatsNewReason =
  | 'show'
  | 'nothing-new'
  | 'locked'
  | 'opening'
  | 'waiting'
  | 'busy'
  | 'not-home'
  | 'permission'
  | 'first-tour'
  | 'seen';

export const HOME_PATH = '/dashboard';

/** `show`, or the first rule that says no. */
export function whatsNewReason(moment: Moment): WhatsNewReason {
  if (moment.cards === 0) return 'nothing-new';
  if (moment.locked) return 'locked';
  if (moment.asked) return 'show';
  if (moment.opening) return 'opening';
  if (moment.waiting) return 'waiting';
  if (moment.busy) return 'busy';
  if (moment.path !== HOME_PATH) return 'not-home';
  if (moment.askingPermission) return 'permission';
  if (moment.seen) return 'seen';
  if (!moment.toured) return 'first-tour';
  return 'show';
}

export type WhatsNewAnswer = {
  show: boolean;
  reason: WhatsNewReason;
  cards: WhatsNewCard[];
  /** False for somebody who asked their phone for less motion. */
  animate: boolean;
  /**
   * Whether a card may give way to the next one by itself. Never with less
   * motion, and never with TalkBack, which needs the time it needs.
   */
  movesOnByItself: boolean;
};

/** The parts of the moment that the caller knows. */
export type WhatsNewQuestion = {
  asked?: boolean;
  /** Read again after every wait, so give the screen of now and not of then. */
  path: () => string;
  /** The first tour is over, or cards of any release were gone through once on this phone. */
  toured: () => Promise<boolean>;
  /** Resolves true once the phone's question about notifications is out of the way. */
  permissionSettled: () => Promise<boolean>;
};

/** The one place that says whether What's new may be shown now, and how. */
export async function whatsNewAnswer(question: WhatsNewQuestion): Promise<WhatsNewAnswer> {
  const asked = question.asked === true;
  const cards = readyCards();
  const [seen, toured, reduceMotion, screenReader] = await Promise.all([
    asked ? false : hasSeenWhatsNew(),
    asked ? true : question.toured(),
    // Not known counts as yes: calm is right for everybody.
    AccessibilityInfo.isReduceMotionEnabled().catch(() => true),
    AccessibilityInfo.isScreenReaderEnabled().catch(() => true),
  ]);

  const moment = (askingPermission: boolean): Moment => ({
    asked,
    locked: isLocked(),
    opening: !opened,
    path: question.path(),
    busy,
    waiting: hasPendingRoute(),
    askingPermission,
    seen: seen || (!asked && seenNow === WHATS_NEW.id),
    toured,
    cards: cards.length,
  });

  // Waiting for the permission question is the slow part, so it comes last and
  // the rest is looked at again after it.
  let reason = whatsNewReason(moment(false));
  if (reason === 'show' && !asked) {
    reason = whatsNewReason(moment(!(await question.permissionSettled())));
  }

  return {
    show: reason === 'show',
    reason,
    cards,
    animate: !reduceMotion,
    movesOnByItself: !reduceMotion && !screenReader,
  };
}

// ── This visit ───────────────────────────────────────────────────────────────

/** The opening screen has gone. */
let opened = false;
let busy = false;

/** The app is starting, with its opening screen over everything. */
export function noteOpening(): void {
  opened = false;
}

/** The opening screen is gone, and the app can be seen. */
export function noteOpened(): void {
  if (opened) return;
  opened = true;
  tell();
}

/**
 * Something else has the person's attention: a link or a notification brought
 * them, a claim is being picked up again, or they have gone to another screen.
 * What's new waits for another visit, and steps aside if it is up.
 */
export function noteBusy(): void {
  busy = true;
  closeWhatsNew();
}

/** A new visit: the person has just unlocked the app after a time away. */
export function startVisit(): void {
  busy = hasPendingRoute();
  tell();
}

// ── Open or closed ───────────────────────────────────────────────────────────

export type WhatsNewState = {
  /** The cards to draw, or null while there is nothing to show. */
  open: Pick<WhatsNewAnswer, 'cards' | 'animate' | 'movesOnByItself'> | null;
  /** Goes up whenever it is worth asking {@link whatsNewAnswer} again. */
  turn: number;
};

let state: WhatsNewState = { open: null, turn: 0 };
const listeners = new Set<() => void>();

function set(next: WhatsNewState): void {
  state = next;
  for (const listener of listeners) listener();
}

function tell(): void {
  set({ ...state, turn: state.turn + 1 });
}

export function getWhatsNew(): WhatsNewState {
  return state;
}

export function subscribeToWhatsNew(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Put the cards up if the answer allows it. They count as seen from this moment,
 * so an app that is closed half-way does not start them again.
 */
export function openWhatsNew(answer: WhatsNewAnswer): void {
  if (!answer.show || state.open) return;
  void markWhatsNewSeen();
  const { cards, animate, movesOnByItself } = answer;
  set({ ...state, open: { cards, animate, movesOnByItself } });
}

export function closeWhatsNew(): void {
  if (state.open) set({ ...state, open: null });
}

/** "What's new" in Settings: always, as often as somebody likes. */
export async function askForWhatsNew(): Promise<void> {
  openWhatsNew(
    await whatsNewAnswer({
      asked: true,
      path: () => HOME_PATH,
      toured: async () => true,
      permissionSettled: async () => true,
    }),
  );
}

// The cards never lie over the lock.
subscribeToLock(closeWhatsNew);

/** Back to the state of a fresh start. Tests only. */
export function resetWhatsNewForTests(): void {
  opened = false;
  busy = false;
  seenNow = null;
  state = { open: null, turn: 0 };
}
