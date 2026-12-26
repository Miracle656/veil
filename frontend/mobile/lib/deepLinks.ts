/**
 * Inbound deep-link resolution for the Veil mobile app.
 *
 * Three families of URL reach the app, and all three must land on the same
 * in-app routes whether the app was cold-started by the link or was already
 * running in the background (warm resume):
 *
 *   1. `veil://pay?...`                  custom scheme (app.config.ts `scheme`)
 *   2. `https://app.useveilapp.xyz/pay?...`    iOS universal link / Android app link
 *   3. `web+stellar:pay?destination=...` SEP-7 payment request
 *
 * Everything here is pure string handling with no React Native or Expo imports,
 * so it can be unit-tested directly and reused by the SEP-7 handler in
 * backlog #38.
 *
 * Inbound links are untrusted input: any app, web page, or QR code can send one.
 * {@link resolveDeepLink} therefore never echoes an arbitrary path back to the
 * router — it matches against a fixed allowlist of routes and copies only known
 * query parameters, falling back to the home route for anything unrecognised.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { StrKey } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';

import { readLink, seedOf } from '../shared/lib/linkCode';
import { notHereRoute } from './notInApp';

/** Custom URL scheme registered by the app (kept in sync with `app.config.ts`). */
export const DEEP_LINK_SCHEME = 'veil';

/** Hosts whose `https://` links are claimed as universal / app links. */
export const APP_HOST = 'app.useveilapp.xyz';
export const ASSOCIATED_DOMAINS = [APP_HOST] as const;

/** SEP-7 URI scheme, without the trailing colon. */
export const SEP7_SCHEME = 'web+stellar';

/** Route used whenever a link is missing, malformed, or unrecognised. */
export const FALLBACK_ROUTE = '/';

/**
 * Hard cap on the length of an inbound URL. SEP-7 caps its URIs at 7168 chars;
 * anything past that is not a real request and is rejected without parsing.
 */
export const MAX_DEEP_LINK_LENGTH = 7168;

/**
 * Routes reachable from outside the app, and the query parameters each one
 * accepts. Parameters outside this list are dropped rather than forwarded, so a
 * crafted link cannot smuggle state into a screen that never expected it.
 */
const LINKABLE_ROUTES: Record<string, readonly string[]> = {
  // `network`, or `n` as pay links have it: Send refuses a link for the other one.
  '/pay': ['to', 'amount', 'asset', 'issuer', 'memo', 'memo_type', 'msg', 'network', 'n', 'uri'],
  '/send': ['to', 'amount', 'asset', 'issuer', 'memo', 'memo_type', 'network', 'n'],
  // `card=who` opens "Who paid?".
  '/receive': ['amount', 'asset', 'issuer', 'card'],
  '/create-wallet': [],
  // The link the Veil Discord bot gives. The code only fills in a field: the
  // screen looks it up and the user still reads a name and approves.
  '/link-discord': ['code'],
  // An older money link: `/claim/<balance id>?network=…&note=…#s=S…`. `resolveInAppPath`
  // makes `id` of the path. What stands after the # is kept in memory, and the route only
  // says where (`k`). A money link of now, `/m#<code>`, never gets here: see `moneyLinkRoute`.
  '/claim': ['id', 'network', 'note'],
  // Read-only destinations for launcher shortcuts (`lib/voice/actions.ts`).
  // `tool` opens one of the DeFi cards on Home. Home opens only a name it knows,
  // and nothing happens there without the passkey.
  '/dashboard': ['tool'],
  '/token/XLM': [],
};

/** Aliases for paths that read naturally in a shared link but are not routes. */
const PATH_ALIASES: Record<string, string> = {
  '': '/',
  '/': '/',
  '/request': '/receive',
  '/payment-request': '/pay',
  // Paths are lowercased before lookup, but asset codes are case-sensitive.
  '/token/xlm': '/token/XLM',
};

/** Pages of the website that are a card on Home in this app. The link opens the card and carries nothing else. */
const CARDS: Record<string, string> = {
  '/perps': '/dashboard?tool=perps',
  '/yield': '/dashboard?tool=yield',
  '/agent-limits': '/dashboard?tool=agent-limits',
  '/pools': '/dashboard?tool=pools',
};

/** What stands after the # of a money link. */
export interface InLink {
  /** The secret key of the link's account, S…. */
  secret: string;
  note: string | null;
}
const MOST_LINKS_IN_MEMORY = 16;
/**
 * The keys of the money links that were opened, until the app is closed. In memory only:
 * never on the disk, and never in a route. One whose money was taken opens nothing more.
 */
const linksInMemory = new Map<string, InLink>();
let linksOpened = 0;

/** Keeps it, and gives the name it is asked for by. */
function rememberInLink(link: InLink): string {
  linksOpened += 1;
  const name = `link-${linksOpened}`;
  linksInMemory.set(name, link);
  for (const oldest of linksInMemory.keys()) {
    if (linksInMemory.size <= MOST_LINKS_IN_MEMORY) break;
    linksInMemory.delete(oldest);
  }
  return name;
}
export const inLink = (name: string): InLink | null => linksInMemory.get(name) ?? null;
/** The key after the # of an older link, or null without one. */
function keyAfterHash(url: string): string | null {
  const hash = url.indexOf('#');
  if (hash === -1) return null;
  return parseQuery(url.slice(hash + 1)).find(([key, value]) => key === 's' && value.trim())?.[1].trim() ?? null;
}

/**
 * The route of `/m#<code>` and `/mt#<code>`, or null when it is another page. The code is
 * read here and goes no further: the route has the network, and where the key is in memory
 * or what is wrong with the code. A code that is not whole has neither.
 */
function moneyLinkRoute(pathAndQuery: string): string | null {
  const link = readLink(pathAndQuery, sha256);
  if (!link) return null;
  const route = `/claim?n=${link.network}`;
  if (!link.ok) return link.why === 'missing' || link.why === 'cut' ? route : `${route}&wrong=${link.why}`;
  const secret = StrKey.encodeEd25519SecretSeed(Buffer.from(seedOf(link.secret, link.network, sha256)));
  return `${route}&k=${rememberInLink({ secret, note: link.note || null })}`;
}

/**
 * SEP-7 `pay` field names mapped onto the query parameters the `/pay` route
 * understands. Full validation of the URI (address checksums, amount ranges,
 * hostile callbacks) belongs to the SEP-7 handler in backlog #38 — this mapping
 * only decides *where* the link goes, and the raw URI is forwarded as `uri` so
 * that handler can re-parse the original, unmodified request.
 */
const SEP7_PARAM_MAP: Record<string, string> = {
  destination: 'to',
  amount: 'amount',
  asset_code: 'asset',
  // The issuer travels with the code: without it the code names no one asset (#704/#791).
  asset_issuer: 'issuer',
  memo: 'memo',
  // SEP-7 senders may declare the memo kind (text/id/hash/return, #704); the
  // send flow validates it before submit.
  memo_type: 'memo_type',
  msg: 'msg',
};

/** Context supplied by expo-router when it hands the app an inbound link. */
export type DeepLinkContext = {
  /**
   * True when the link cold-started the app, false on a warm resume. Resolution
   * is identical for both — the flag is threaded through only so callers can
   * distinguish the two when logging.
   */
  initial?: boolean;
};

/** The card on Home that has taken the place of this page, or null. */
export function cardRoute(path: string): string | null {
  const bare = path.split(/[?#]/)[0] ?? '';
  return Object.prototype.hasOwnProperty.call(CARDS, bare) ? CARDS[bare] : null;
}

function isAssociatedDomain(host: string): boolean {
  return (ASSOCIATED_DOMAINS as readonly string[]).includes(host.toLowerCase());
}

/**
 * Split a URL into its path and query without using the `URL` constructor,
 * which rejects non-special schemes like `web+stellar:` inconsistently across
 * Hermes, Node, and browsers.
 */
function splitPathAndQuery(rest: string): { path: string; query: string } {
  const withoutFragment = rest.split('#')[0] ?? '';
  const queryIndex = withoutFragment.indexOf('?');
  return queryIndex === -1
    ? { path: withoutFragment, query: '' }
    : {
        path: withoutFragment.slice(0, queryIndex),
        query: withoutFragment.slice(queryIndex + 1),
      };
}

/** Normalise a raw path to a single leading slash and no trailing slash. */
function normalizePath(path: string): string {
  const decoded = decodeURIComponent(path.trim());
  const trimmed = `/${decoded.replace(/^\/+/, '').replace(/\/+$/, '')}`;
  return trimmed === '/' ? '/' : trimmed.toLowerCase();
}

/**
 * Decode one query component. React Native's own `URLSearchParams` is a stub
 * whose accessors throw, so query strings are parsed by hand here rather than
 * depending on which polyfill happens to be installed at launch time.
 */
function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    // A malformed percent-escape is not worth discarding the whole link over.
    return value;
  }
}

function parseQuery(query: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const part of query.split('&')) {
    if (!part) continue;
    const equalsIndex = part.indexOf('=');
    const key = equalsIndex === -1 ? part : part.slice(0, equalsIndex);
    const value = equalsIndex === -1 ? '' : part.slice(equalsIndex + 1);
    pairs.push([decodeComponent(key), decodeComponent(value)]);
  }
  return pairs;
}

const CARRIED = 'hex-';

/**
 * A value of a payment request, for a parameter of a route. One with a percent sign
 * goes as hex, so that it arrives as it was written; Send turns it back with
 * {@link carried}.
 */
function carry(value: string): string {
  if (!value.includes('%') && !value.startsWith(CARRIED)) return value;
  return CARRIED + Array.from(new TextEncoder().encode(value), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The value that a payment request had. */
export function carried(param: string): string {
  const hex = param.startsWith(CARRIED) ? param.slice(CARRIED.length) : '';
  if (!/^([0-9a-f]{2})+$/.test(hex)) return param;
  return decodeURIComponent(hex.replace(/../g, '%$&'));
}

/** The routes that end in Send, which reads what was carried. */
const TO_SEND = ['/pay', '/send'];

function buildTarget(route: string, query: string, rename?: Record<string, string>): string {
  const allowed = LINKABLE_ROUTES[route];
  if (!allowed) return FALLBACK_ROUTE;

  const forwarded: Array<[string, string]> = [];
  const seen = new Set<string>();

  for (const [rawKey, value] of parseQuery(query)) {
    const key = rename ? rename[rawKey] : rawKey;
    // First occurrence wins; a repeated key must not overwrite it.
    if (!key || !allowed.includes(key) || seen.has(key)) continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    seen.add(key);
    forwarded.push([key, TO_SEND.includes(route) ? carry(trimmed) : trimmed]);
  }

  if (forwarded.length === 0) return route;
  const serialized = forwarded
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${route}?${serialized}`;
}

/**
 * Resolve an inbound URL to an in-app route.
 *
 * Always returns a path the router can navigate to; unrecognised, malformed, or
 * foreign links resolve to {@link FALLBACK_ROUTE} rather than throwing, because
 * a throw here happens during launch and would take the app down with it.
 *
 * @example
 * resolveDeepLink('veil://pay?to=GABC&amount=10')          // '/pay?to=GABC&amount=10'
 * resolveDeepLink('https://app.useveilapp.xyz/receive')          // '/receive'
 * resolveDeepLink('web+stellar:pay?destination=GABC')      // '/pay?to=GABC&uri=…'
 * resolveDeepLink('https://evil.example/pay')              // '/'
 */
export function resolveDeepLink(url: string, _context: DeepLinkContext = {}): string {
  if (typeof url !== 'string') return FALLBACK_ROUTE;
  const raw = url.trim();
  if (!raw || raw.length > MAX_DEEP_LINK_LENGTH) return FALLBACK_ROUTE;

  try {
    // expo-router hands `+native-intent` an already-stripped path (e.g. `/pay?x=1`)
    // when the link matched the app's own scheme, so accept that shape too.
    if (raw.startsWith('/')) {
      return resolveInAppPath(raw);
    }

    const schemeEnd = raw.indexOf(':');
    if (schemeEnd === -1) return FALLBACK_ROUTE;
    const scheme = raw.slice(0, schemeEnd).toLowerCase();
    const rest = raw.slice(schemeEnd + 1);

    if (scheme === SEP7_SCHEME) {
      return resolveSep7Uri(rest, raw);
    }

    if (scheme === DEEP_LINK_SCHEME) {
      // `veil://pay?x=1` and the host-less `veil:pay?x=1` are both valid.
      return resolveInAppPath(rest.replace(/^\/\//, '/'));
    }

    if (scheme === 'https' || scheme === 'http') {
      return resolveWebLink(rest);
    }

    return FALLBACK_ROUTE;
  } catch {
    return FALLBACK_ROUTE;
  }
}

function resolveInAppPath(pathAndQuery: string): string {
  const moneyLink = moneyLinkRoute(pathAndQuery);
  if (moneyLink) return moneyLink;
  const { path, query } = splitPathAndQuery(pathAndQuery);
  const normalized = normalizePath(path);
  // `/claim/<balanceId>`: the id is case-sensitive, so take it from the raw path.
  const claimMatch = /^\/claim\/([^/]+)$/i.exec(`/${decodeURIComponent(path.trim()).replace(/^\/+/, '').replace(/\/+$/, '')}`);
  if (claimMatch?.[1] || normalized === '/claim') {
    const id = claimMatch?.[1];
    const target = buildTarget('/claim', [id && `id=${encodeURIComponent(id)}`, query].filter(Boolean).join('&'));
    const secret = id ? keyAfterHash(pathAndQuery) : null;
    return secret ? `${target}&k=${rememberInLink({ secret, note: null })}` : target;
  }
  const payLink = /^\/pay\/([a-z0-9]{1,120})\/?$/i.exec(path.trim());
  if (payLink) {
    // `/pay/M…?n=testnet&asset=XLM&amount=5`: the pay link of a deposit address. It
    // goes to Send whole, because Send refuses one with anything wrong or said twice.
    return `/send?link=${encodeURIComponent(carry(`https://${APP_HOST}/pay/${payLink[1]}${query ? `?${query}` : ''}`))}`;
  }
  const card = cardRoute(normalized);
  if (card) return card;
  const route = PATH_ALIASES[normalized] ?? normalized;
  // Pages that are not in the app: say so there, and drop what the link carried.
  const notHere = notHereRoute(route);
  if (notHere) return notHere;
  if (!(route in LINKABLE_ROUTES)) return FALLBACK_ROUTE;
  return buildTarget(route, query);
}

function resolveWebLink(rest: string): string {
  // `rest` is everything after `https:` — strip the `//` and peel off the host.
  const authorityAndPath = rest.replace(/^\/\//, '');
  const slashIndex = authorityAndPath.search(/[/?#]/);
  const authority = slashIndex === -1 ? authorityAndPath : authorityAndPath.slice(0, slashIndex);
  // Drop any userinfo (`user@host`) and port so `evil.com@app.useveilapp.xyz` cannot
  // masquerade as an associated domain.
  const host = authority.split('@').pop()?.split(':')[0] ?? '';
  if (!isAssociatedDomain(host)) return FALLBACK_ROUTE;

  const pathAndQuery = slashIndex === -1 ? '/' : authorityAndPath.slice(slashIndex);
  return resolveInAppPath(pathAndQuery);
}

function resolveSep7Uri(rest: string, originalUri: string): string {
  const { path, query } = splitPathAndQuery(rest);
  // SEP-7 puts the operation where a path would go: `web+stellar:pay?…`.
  if (path.replace(/^\/+/, '').toLowerCase() !== 'pay') return FALLBACK_ROUTE;

  const target = buildTarget('/pay', query, SEP7_PARAM_MAP);
  const separator = target.includes('?') ? '&' : '?';
  return `${target}${separator}uri=${encodeURIComponent(carry(originalUri))}`;
}
