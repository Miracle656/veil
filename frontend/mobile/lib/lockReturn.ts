/**
 * Where the app was when it locked, so unlocking puts the user back there.
 *
 * The auto-lock `replace`s to `/lock`, which discards the route it was on;
 * unlocking then landed on the dashboard no matter what. Being thrown out of a
 * half-filled swap or cash-out because the screen dimmed is the kind of thing
 * that makes an app feel like it forgets you.
 *
 * Deliberately in memory only. A remembered route is a convenience for one
 * uninterrupted sitting, not state worth reviving after the process dies — a
 * cold start should begin at the beginning.
 *
 * Kept separate from `pendingRoute`, which serves notification taps. The two
 * can be set in the same few frames (a tap wakes the app, the lock fires), and
 * sharing one slot would let whichever landed second silently erase the other.
 * With two slots the lock restores the screen and the notification's
 * destination then opens over it, which is what both intents asked for.
 */

/** Routes that must never be returned to: entry points, and the lock itself. */
const NEVER_RETURN = ['/', '/lock', '/index'];

let lockedFrom: string | null = null;

/**
 * Record the route the lock is covering. Ignores entry routes, so a lock during
 * startup doesn't pin the user to the splash.
 */
export function rememberLockReturn(path: string | null | undefined): void {
  if (!path) return;
  if (NEVER_RETURN.includes(path)) return;
  if (path.startsWith('/onboarding')) return;
  lockedFrom = path;
}

/**
 * The address of a screen as the router was given it: its path, and what the
 * path leaves out. Without the second part a claim link comes back from the lock
 * with no payment in it, and a filled-in Send comes back empty.
 *
 * `inPath` holds the names already written into the path (`/token/[id]`).
 */
export function hrefOf(
  pathname: string,
  params: Record<string, string | string[] | undefined>,
  inPath: readonly string[] = [],
): string {
  const query = Object.entries(params)
    .filter(([name]) => !inPath.includes(name))
    .flatMap(([name, value]) =>
      typeof value === 'string' && value
        ? [`${encodeURIComponent(name)}=${encodeURIComponent(value)}`]
        : [],
    )
    .join('&');
  return query ? `${pathname}?${query}` : pathname;
}

/** Take the remembered route, if any. Returns it once and forgets it. */
export function takeLockReturn(): string | null {
  const path = lockedFrom;
  lockedFrom = null;
  return path;
}

/** Drop the remembered route without navigating — for signing out, or a reset. */
export function clearLockReturn(): void {
  lockedFrom = null;
}

/** How long the app may be away before coming back asks for the phone's lock. */
export const BACKGROUND_GRACE_MS = 60_000;

/**
 * Whether the app has decided to lock and the lock screen is not up yet. The
 * router moves a moment after it is asked to, and nothing else may navigate in
 * between.
 */
let lockDue = false;
/** The lock is on screen: the one at the start, or the /lock route. */
let lockUp = false;
/** When the app left the screen with a wallet in it, or null while it is up. */
let leftAt: number | null = null;

const lockListeners = new Set<() => void>();

/** Hear about every lock, so that whatever lies over the app can step aside. */
export function subscribeToLock(listener: () => void): () => void {
  lockListeners.add(listener);
  return () => {
    lockListeners.delete(listener);
  };
}

function tellLocked(): void {
  for (const listener of lockListeners) listener();
}

/** The app is on its way to the lock screen. */
export function noteLockDue(): void {
  lockDue = true;
  tellLocked();
}

/** The lock screen is up; from here on the route itself says so. */
export function noteLockShown(): void {
  lockDue = false;
  lockUp = true;
  tellLocked();
}

/** The person has passed the lock, or there was nothing to lock. */
export function noteUnlocked(): void {
  lockDue = false;
  lockUp = false;
}

export function isLockDue(): boolean {
  return lockDue;
}

/** The app went to the background. Only noted while the lock is armed. */
export function noteAppLeft(now: number = Date.now()): void {
  leftAt = now;
}

/** The app is back. Says whether it was away long enough to ask for the lock. */
export function noteAppBack(now: number = Date.now()): boolean {
  const long = leftAt !== null && now - leftAt > BACKGROUND_GRACE_MS;
  leftAt = null;
  return long;
}

/**
 * Whether the wallet is behind the lock right now, or will be in a moment: the
 * lock is up, it was asked for, or the app is just coming back from a long time
 * away. A link can arrive in any of these moments, and it has to wait.
 */
export function isLocked(now: number = Date.now()): boolean {
  return lockDue || lockUp || (leftAt !== null && now - leftAt > BACKGROUND_GRACE_MS);
}
