import fs from 'fs';
import path from 'path';

import {
  ASSISTANT_SCREEN_ROUTES,
  SCREEN_NOT_IN_APP,
  SCREEN_TITLE_MAX,
  parseScreenIntent,
  routeForScreen,
  wordsAbove,
  type AssistantScreenId,
} from '../assistantScreens';

const APP_DIR = path.join(__dirname, '..', '..', 'app');

/** True when expo-router has a screen file for this route. */
function routeExists(route: string): boolean {
  const rel = route.split('?')[0].replace(/^\//, '');
  const candidates = [
    `${rel}.tsx`,
    path.join(rel, 'index.tsx'),
    path.join('(tabs)', `${rel}.tsx`),
    path.join('(tabs)', rel, 'index.tsx'),
  ];
  return candidates.some((c) => fs.existsSync(path.join(APP_DIR, c)));
}

describe('ASSISTANT_SCREEN_ROUTES', () => {
  const entries = Object.entries(ASSISTANT_SCREEN_ROUTES) as [AssistantScreenId, string | null][];

  it.each(entries.filter(([, route]) => route !== null))('%s leads to a screen that exists (%s)', (_id, route) => {
    expect(routeExists(route as string)).toBe(true);
  });

  it('never leads to deleting the wallet, recovery, the lock screen or revealing a key', () => {
    for (const [, route] of entries) {
      if (!route) continue;
      expect(route).not.toMatch(/danger|recover|lock|reveal-secret|backup|login|create-wallet/);
    }
  });

  it.each(['assistant_allowance', 'vault', 'private_send', 'shield', 'unshield'] as const)(
    'says %s is in the web wallet, instead of opening something that only looks like it',
    (screen) => {
      expect(routeForScreen(screen)).toBeNull();
      expect(SCREEN_NOT_IN_APP).toBe('This is in the Veil web wallet, at app.useveilapp.xyz.');
    },
  );
});

describe('the cards of the deck', () => {
  it('opens Yield and the pools on Home, by the names they have there', () => {
    expect(routeForScreen('earn')).toBe('/dashboard?tool=yield');
    expect(routeForScreen('pools')).toBe('/dashboard?tool=pools');
    expect(parseScreenIntent({ screen: 'earn', title: 'Earn' })).toEqual({ screen: 'earn', title: 'Yield' });
  });
});

describe('parseScreenIntent', () => {
  it('accepts a screen this app knows', () => {
    expect(parseScreenIntent({ screen: 'airtime', title: 'Airtime' })).toEqual({ screen: 'airtime', title: 'Airtime' });
  });

  it.each([
    ['an unknown screen', { screen: 'delete_wallet', title: 'Delete' }],
    ['a route instead of an id', { screen: '/settings/danger', title: 'x' }],
    ['an inherited property name', { screen: 'constructor', title: 'x' }],
    ['a prototype key', { screen: '__proto__', title: 'x' }],
    ['a number', { screen: 3, title: 'x' }],
    ['nothing', null],
    ['a string', 'airtime'],
  ])('refuses %s', (_label, value) => {
    expect(parseScreenIntent(value)).toBeUndefined();
  });

  it('never takes the route from the reply', () => {
    const intent = parseScreenIntent({ screen: 'send', title: 'Send', href: '/settings/danger', route: '/settings/danger' });
    expect(intent).toEqual({ screen: 'send', title: 'Send' });
    expect(routeForScreen(intent!.screen)).toBe('/send');
  });

  it('cuts a long title and replaces an empty one', () => {
    expect(parseScreenIntent({ screen: 'send', title: 'x'.repeat(200) })!.title).toHaveLength(SCREEN_TITLE_MAX);
    expect(parseScreenIntent({ screen: 'send', title: '   ' })!.title).toBe('this screen');
    expect(parseScreenIntent({ screen: 'send' })!.title).toBe('this screen');
  });
});

describe('wordsAbove', () => {
  const said = 'Use the button below to open Pools.';

  it('leaves out what the assistant says about a button that is not there', () => {
    expect(wordsAbove(said, { screen: 'vault', title: 'Vault' })).toBe('');
  });

  it('keeps it when the button is there', () => {
    expect(wordsAbove(said, { screen: 'send', title: 'Send' })).toBe(said);
  });
});
