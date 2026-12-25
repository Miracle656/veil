/**
 * What a browser gives the website and a phone does not: `localStorage`, `window`,
 * `DOMException`, and a `fetch` for which "/api/…" is Veil's own server.
 * scripts/copy-shared.mjs imports them where a copied file uses them. They are
 * never put on the global object, where other code would find them and start to
 * behave as in a browser.
 */
import { deviceStore } from './deviceStore';

// ── Storage ──────────────────────────────────────────────────────────────────────

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const calls: Store = {
  getItem: (key) => deviceStore.get(key),
  setItem: (key, value) => deviceStore.set(key, String(value)),
  removeItem: (key) => deviceStore.remove(key),
};

/** As in a browser, a write that does not work throws, and `Object.keys` gives what is kept. */
export const localStorage: Store & Record<string, unknown> = new Proxy({} as Store & Record<string, unknown>, {
  get: (_, name) => (Object.prototype.hasOwnProperty.call(calls, name) ? calls[name as keyof Store] : undefined),
  ownKeys: () => deviceStore.keys(),
  getOwnPropertyDescriptor: (_, name) => ({
    value: deviceStore.get(String(name)),
    enumerable: true,
    configurable: true,
    writable: true,
  }),
});

// ── The window ───────────────────────────────────────────────────────────────────

/** There is one of it, so nothing is heard from another tab, and no EVM wallet lives in it. */
export const window = {
  localStorage,
  addEventListener: (_type: string, _listener: (event: never) => void): void => {},
  removeEventListener: (_type: string, _listener: (event: never) => void): void => {},
  dispatchEvent: (_event: unknown): boolean => true,
};

/** Only what the shared code asks of it: a name to tell a stopped payment by. */
export const DOMException = class extends Error {
  constructor(message: string, name: string) {
    super(message);
    this.name = name;
  }
};

// ── The server ───────────────────────────────────────────────────────────────────

/** The website whose server the app asks. The same for every build: the routes are Veil's own. */
export const VEIL_SERVER = 'https://app.useveilapp.xyz';

/**
 * React Native's fetch puts "?_=…" behind an address when told `cache: 'no-store'`,
 * and keeps no cache of its own, so that is left out. It also follows a redirect
 * whatever it is told: one that was not wanted is refused when the answer is here.
 */
export const fetch: typeof globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' && input.startsWith('/api/') ? `${VEIL_SERVER}${input}` : input;
  const { cache: _cache, redirect, ...rest } = init ?? {};
  const response = await globalThis.fetch(url, init && { ...rest, ...(redirect && { redirect }) });
  if (redirect === 'error' && typeof url === 'string' && response.url && !sameAddress(response.url, url)) {
    throw new TypeError('This address sent Veil on to another one, so nothing was read from it.');
  }
  return response;
};

const sameAddress = (one: string, other: string): boolean => {
  const { origin, pathname, search } = new URL(one);
  const wanted = new URL(other);
  return origin === wanted.origin && pathname === wanted.pathname && search === wanted.search;
};
