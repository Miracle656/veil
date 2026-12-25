/**
 * When the offline screen may cover the app.
 *
 * "Continue anyway" has to mean it. On a network that blocks our check, the
 * phone tries again every few seconds. The screen stays away until the
 * connection has held for a while, so that only a new loss brings it back.
 */

/** How long a connection has to hold before a loss counts as a new one. */
export const STEADY_MS = 60_000;

let waved = false;
let onlineSince: number | null = null;

/** The person chose to go on without a connection. */
export function goOnOffline(): void {
  waved = true;
  onlineSince = null;
}

/** Tell it what the check says, each time that changes. */
export function noteConnection(isOnline: boolean, now: number = Date.now()): void {
  if (isOnline) {
    onlineSince ??= now;
    return;
  }
  if (onlineSince !== null && now - onlineSince >= STEADY_MS) waved = false;
  onlineSince = null;
}

export function mayCoverApp(): boolean {
  return !waved;
}

/** Back to the state of a fresh start. Tests only. */
export function resetOfflineScreenForTests(): void {
  waved = false;
  onlineSince = null;
}
