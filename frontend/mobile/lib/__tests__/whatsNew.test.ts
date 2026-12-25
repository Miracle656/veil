import AsyncStorage from '@react-native-async-storage/async-storage';
import { AccessibilityInfo } from 'react-native';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import { noteLockDue, noteUnlocked } from '../lockReturn';
import { clearPendingRoute, setPendingRoute } from '../pendingRoute';
import {
  askForWhatsNew,
  getWhatsNew,
  hasSeenWhatsNew,
  HOME_PATH,
  markWhatsNewSeen,
  MAX_CARDS,
  noteBusy,
  noteOpened,
  openWhatsNew,
  readyCards,
  resetWhatsNewForTests,
  startVisit,
  WHATS_NEW,
  WHATS_NEW_SEEN_KEY,
  whatsNewAnswer,
  whatsNewReason,
  type Moment,
  type WhatsNewQuestion,
} from '../whatsNew';

/** The cards of the deck on Home, as its file names them. */
const TOOL_IDS = [...readFileSync(join(__dirname, '..', '..', 'components', 'home', 'tools.tsx'), 'utf8').matchAll(/\{ id: '([a-z-]+)'/g)].map((m) => m[1]);

const GOOD: Moment = {
  asked: false,
  locked: false,
  opening: false,
  path: HOME_PATH,
  busy: false,
  waiting: false,
  askingPermission: false,
  seen: false,
  toured: true,
  cards: 3,
};

const QUESTION: WhatsNewQuestion = {
  path: () => HOME_PATH,
  toured: async () => true,
  permissionSettled: async () => true,
};

let reduceMotion: jest.SpyInstance;
let screenReader: jest.SpyInstance;

beforeEach(async () => {
  await AsyncStorage.clear();
  resetWhatsNewForTests();
  noteUnlocked();
  clearPendingRoute();
  noteOpened();
  reduceMotion = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  screenReader = jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
});
afterEach(() => jest.restoreAllMocks());

describe('the release', () => {
  it('has its own id and no more than five cards', () => {
    expect(WHATS_NEW.id).toMatch(/^\d{4}-\d{2}-[a-z0-9-]+$/);
    expect(WHATS_NEW.cards.length).toBeGreaterThan(0);
    expect(WHATS_NEW.cards.length).toBeLessThanOrEqual(MAX_CARDS);
    expect(new Set(WHATS_NEW.cards.map((card) => card.id)).size).toBe(WHATS_NEW.cards.length);
  });

  it.each(WHATS_NEW.cards.map((card) => [card.id, card] as const))(
    'says what %s is in a sentence or two',
    (_id, card) => {
      expect(card.title).not.toBe('');
      expect(card.title.split('\n')).toHaveLength(2);
      // Two short sentences at most: it is read in six seconds.
      expect(card.sentence).toMatch(/^[^.!?]+\.( [^.!?]+\.)?$/);
    },
  );

  it('only points at screens the app has', () => {
    const app = join(__dirname, '..', '..', 'app');
    const files = readdirSync(app, { recursive: true }) as string[];
    const routes = files.map((file) =>
      `/${file.replace(/\.tsx?$/, '').replace(/\([^)]*\)\//g, '')}`.replace(/\/index$/, ''),
    );
    for (const card of readyCards()) {
      const [route, asked] = card.route.split('?');
      expect([route, routes.includes(route)]).toEqual([route, true]);
      const tool = /^tool=(.+)$/.exec(asked ?? '')?.[1];
      if (tool) expect([tool, TOOL_IDS.includes(tool)]).toEqual([tool, true]);
    }
  });

  it('leaves out what does not work yet', () => {
    const [first, second] = WHATS_NEW.cards;
    expect(readyCards({ id: 'r', cards: [{ ...first, ready: false }, second] })).toEqual([second]);
  });
});

describe('the rules', () => {
  it('shows on Home when nothing speaks against it', () => {
    expect(whatsNewReason(GOOD)).toBe('show');
  });

  it.each([
    ['locked', { locked: true }],
    ['opening', { opening: true }],
    ['waiting', { waiting: true }],
    ['busy', { busy: true }],
    ['not-home', { path: '/send' }],
    ['not-home', { path: '/claim' }],
    ['not-home', { path: '/' }],
    ['permission', { askingPermission: true }],
    ['seen', { seen: true }],
    ['first-tour', { toured: false }],
    ['seen', { seen: true, toured: false }],
    ['nothing-new', { cards: 0 }],
  ] as const)('says %s for %j', (reason, change) => {
    expect(whatsNewReason({ ...GOOD, ...change })).toBe(reason);
  });

  it('gives way to nothing but the lock when somebody asked for it', () => {
    const asked = { ...GOOD, asked: true, seen: true, toured: false, busy: true, path: '/settings' };
    expect(whatsNewReason(asked)).toBe('show');
    expect(whatsNewReason({ ...asked, locked: true })).toBe('locked');
  });
});

describe('the answer for this moment', () => {
  const reason = async (change: Partial<WhatsNewQuestion> = {}) =>
    (await whatsNewAnswer({ ...QUESTION, ...change })).reason;

  it('is yes on a plain start', async () => {
    const answer = await whatsNewAnswer(QUESTION);
    expect(answer).toMatchObject({ show: true, reason: 'show' });
    expect(answer.cards).toEqual(readyCards());
  });

  it('waits for the opening screen to go', async () => {
    resetWhatsNewForTests();
    expect(await reason()).toBe('opening');
    noteOpened();
    expect(await reason()).toBe('show');
  });

  it('is no while the lock is due or up', async () => {
    noteLockDue();
    expect(await reason()).toBe('locked');
  });

  it('is no while a link or a notification waits', async () => {
    setPendingRoute('/transactions');
    expect(await reason()).toBe('waiting');
  });

  it('is no in a visit that has a purpose, and yes in the next one', async () => {
    noteBusy();
    expect(await reason()).toBe('busy');
    startVisit();
    expect(await reason()).toBe('show');
  });

  it('is no in a visit that a waiting link has started', async () => {
    setPendingRoute('/claim?id=1');
    startVisit();
    clearPendingRoute();
    expect(await reason()).toBe('busy');
  });

  it('leaves somebody new to the first tour, and to the question about notifications after it', async () => {
    const never = jest.fn(async () => false);
    expect(await reason({ toured: async () => false, permissionSettled: never })).toBe('first-tour');
    expect(never).not.toHaveBeenCalled();
  });

  it('looks again after the question about notifications', async () => {
    expect(await reason({ permissionSettled: async () => false })).toBe('permission');
    const linkMeanwhile = async () => {
      noteBusy();
      return true;
    };
    expect(await reason({ permissionSettled: linkMeanwhile })).toBe('busy');
  });

  it('comes once for each release', async () => {
    openWhatsNew(await whatsNewAnswer(QUESTION));
    expect(getWhatsNew().open).not.toBeNull();
    expect(await reason()).toBe('seen');

    // The next start of the app, and then the next release.
    resetWhatsNewForTests();
    noteOpened();
    expect(await reason()).toBe('seen');
    expect(await hasSeenWhatsNew('2027-02-next')).toBe(false);
  });

  it('does not nag when the phone cannot remember', async () => {
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('storage'));
    expect(await reason()).toBe('seen');
  });

  it('comes from Settings as often as somebody likes', async () => {
    await markWhatsNewSeen();
    await askForWhatsNew();
    expect(getWhatsNew().open?.cards).toEqual(readyCards());
  });
});

describe('motion', () => {
  const moves = async () => {
    const { animate, movesOnByItself } = await whatsNewAnswer(QUESTION);
    return { animate, movesOnByItself };
  };

  it('may move on by itself for everybody else', async () => {
    expect(await moves()).toEqual({ animate: true, movesOnByItself: true });
  });

  it('never does with less motion', async () => {
    reduceMotion.mockResolvedValue(true);
    expect(await moves()).toEqual({ animate: false, movesOnByItself: false });
  });

  it('never does with TalkBack', async () => {
    screenReader.mockResolvedValue(true);
    expect(await moves()).toEqual({ animate: true, movesOnByItself: false });
  });

  it('stays calm when the phone does not say', async () => {
    reduceMotion.mockRejectedValue(new Error('no answer'));
    screenReader.mockRejectedValue(new Error('no answer'));
    expect(await moves()).toEqual({ animate: false, movesOnByItself: false });
  });
});

it('steps aside for the lock and for a link', async () => {
  await askForWhatsNew();
  noteLockDue();
  expect(getWhatsNew().open).toBeNull();

  noteUnlocked();
  await askForWhatsNew();
  noteBusy();
  expect(getWhatsNew().open).toBeNull();
});

it('is stored under a key of its own', async () => {
  await markWhatsNewSeen();
  expect(await AsyncStorage.getItem(WHATS_NEW_SEEN_KEY)).toBe(WHATS_NEW.id);
});
