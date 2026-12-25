import { resolveDeepLink } from '../deepLinks';
import { NOT_IN_APP, notHereRoute, notInAppWords } from '../notInApp';
import { routeForNotificationResponse } from '../notifications';

jest.mock('expo-notifications', () => ({}));

const response = (route: string) => ({
  notification: { request: { content: { data: { route } } } },
});

describe('a link from outside to something that is not in the app', () => {
  it.each([
    ['veil://betting', 'betting'],
    ['veil://Data/', 'data'],
    ['veil://electricity?meter=123', 'electricity'],
    ['veil://power', 'power'],
    ['https://app.useveilapp.xyz/bills', 'bills'],
    ['https://app.useveilapp.xyz/vault', 'vault'],
    ['veil://privacy/shield', 'privacy/shield'],
  ])('%s says so instead of opening it', (url, page) => {
    expect(resolveDeepLink(url)).toBe(`/not-here?page=${encodeURIComponent(page)}`);
  });

  it('carries nothing from the link along', () => {
    expect(resolveDeepLink('veil://betting?amount=500&to=GABC#s=1')).toBe('/not-here?page=betting');
  });

  it('is the same from a notification', () => {
    expect(routeForNotificationResponse(response('/cabletv'))).toBe('/not-here?page=cabletv');
    expect(routeForNotificationResponse(response('/betting?x=1'))).toBe('/not-here?page=betting');
    expect(routeForNotificationResponse(response('/transactions'))).toBe('/transactions');
    expect(routeForNotificationResponse(response('/pools'))).toBe('/dashboard?tool=pools');
  });

  it('leaves every other path alone', () => {
    for (const path of ['/send', '/airtime', '/database', '/', '/constructor', '/__proto__']) {
      expect(notHereRoute(path)).toBeNull();
    }
    expect(resolveDeepLink('veil://receive')).toBe('/receive');
    expect(resolveDeepLink('veil://settings/admin')).toBe('/');
  });
});

describe('what it says', () => {
  it('for each page says whether it is in the web wallet or not in Veil at all', () => {
    for (const [path, { where }] of Object.entries(NOT_IN_APP)) {
      const { title, body } = notInAppWords(path.slice(1));
      if (where === 'web') {
        expect(title).toMatch(/web wallet/);
        expect(body).toContain('app.useveilapp.xyz');
      } else {
        expect(title).toMatch(/not in Veil$/);
      }
      expect(`${title} ${body}`).not.toMatch(/soon|yet|for now/i);
    }
  });

  it('speaks correctly of one thing and of several', () => {
    expect(notInAppWords('betting').title).toBe('Betting is not in Veil');
    expect(notInAppWords('bills').title).toBe('Bill payments are not in Veil');
    expect(notInAppWords('privacy').title).toBe('Private payments are in the Veil web wallet');
  });

  it.each([undefined, '', 'nonsense', 'constructor', '<b>'])('has honest words for %p too', (page) => {
    expect(notInAppWords(page)).toEqual({
      title: 'This page is not in Veil',
      body: 'Nothing was opened and nothing was paid.',
    });
  });
});
