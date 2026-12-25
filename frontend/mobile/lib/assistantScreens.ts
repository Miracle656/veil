/**
 * Where each screen the assistant can name lives in this app.
 *
 * The assistant sends back only a screen's id (packages/agent/src/screens.ts
 * on the server). The route comes from this table, never from the reply, so a
 * reply can only ever lead to one of these screens. The assistant never does
 * the thing itself: it names a screen, the app shows a button, and the person
 * does it there, where the amounts are shown and the passkey is asked for.
 *
 * `null` means the assistant knows the screen but this app does not have it.
 * The person is told so, instead of being sent somewhere that looks close.
 */
export const ASSISTANT_SCREEN_ROUTES = {
  dashboard: '/dashboard',
  activity: '/activity',
  send: '/send',
  receive: '/receive',
  swap: '/swap',
  // Yield is a card of the deck on Home, and so are the pools.
  earn: '/dashboard?tool=yield',
  invest: '/explore',
  assets: '/assets',
  buy_naira: '/buy-ngn',
  cash_out: '/cash-out',
  airtime: '/airtime',
  identity_check: '/verify',
  // Not a page of this app. The older pages /buy and /withdraw are not led to any more.
  anchor_deposit: null,
  anchor_withdraw: null,
  contacts: '/contacts',
  bulk_payout: '/bulk-payout',
  multisig: '/multisig',
  vault: null,
  pools: '/dashboard?tool=pools',
  collectibles: '/nfts',
  veil_ians: '/veil-ians',
  names: '/names',
  dapps: '/dapps',
  private_send: null,
  shield: null,
  unshield: null,
  // The assistant's own allowance is set up in the web wallet.
  assistant_allowance: null,
  spending_permissions: '/settings/permissions',
  passkeys: '/settings/passkeys',
  security: '/settings/security',
  spending_account: '/settings/fee-payer',
  profile: '/settings/profile',
  privacy_settings: '/settings/privacy',
  settings: '/settings',
  about: '/settings/about',
} as const satisfies Record<string, string | null>;

export type AssistantScreenId = keyof typeof ASSISTANT_SCREEN_ROUTES;

/** What the assistant named, checked: a screen this app knows, and a short title for the button. */
export type ScreenIntent = { screen: AssistantScreenId; title: string };

export const SCREEN_TITLE_MAX = 40;

/**
 * A screen hand-off from the server, or undefined when it is not one this app
 * knows. The title is the assistant's, used as text only and cut to a sane
 * length; the id must be one of this app's own.
 */
export function parseScreenIntent(value: unknown): ScreenIntent | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { screen, title } = value as { screen?: unknown; title?: unknown };
  if (typeof screen !== 'string') return undefined;
  if (!Object.prototype.hasOwnProperty.call(ASSISTANT_SCREEN_ROUTES, screen)) return undefined;
  const known = screen as AssistantScreenId;
  const label = typeof title === 'string' && title.trim() ? title.trim().slice(0, SCREEN_TITLE_MAX) : 'this screen';
  return { screen: known, title: OWN_TITLES[known] ?? label };
}

/** What the button calls a screen, where this app has another name for it than the assistant. */
export const OWN_TITLES: Partial<Record<AssistantScreenId, string>> = { earn: 'Yield', invest: 'Prices', assets: 'Coins', bulk_payout: 'Pay several', dapps: 'Apps' };

/** The route for a screen, or null when it is not in this app. */
export function routeForScreen(screen: AssistantScreenId): string | null {
  return ASSISTANT_SCREEN_ROUTES[screen];
}

/**
 * The assistant's words over the button. It writes them without knowing which
 * screens this app has, so where there is no button they would point at nothing:
 * then only {@link SCREEN_NOT_IN_APP} is shown.
 */
export function wordsAbove(text: string, intent: ScreenIntent): string {
  return routeForScreen(intent.screen) === null ? '' : text.trim();
}

/** What to say when the assistant names a screen this app does not have. */
export const SCREEN_NOT_IN_APP = 'This is in the Veil web wallet, at app.useveilapp.xyz.';
