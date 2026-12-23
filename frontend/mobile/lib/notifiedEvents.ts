/**
 * Which movement of funds each notification was about.
 *
 * A notification carries the id of an activity row. One payment can reach the
 * feed under more than one id: the indexer's, the contract event's and the
 * Horizon operation's (see `movementKey` in lib/activityFeed.ts). This keeps the
 * movement next to the id, so the history screen finds the payment when it now
 * has another id.
 *
 * In memory only, and never part of a notification. After the app was closed a
 * payment is found by its id alone.
 */

/** Far more than anybody has waiting in the notification list. */
const LIMIT = 100;

const movements = new Map<string, string>();

/** Remember the movement behind a notification. The oldest one makes room. */
export function rememberNotifiedEvent(eventId: string, movement: string): void {
  movements.delete(eventId);
  movements.set(eventId, movement);
  if (movements.size > LIMIT) {
    const oldest = movements.keys().next().value;
    if (oldest !== undefined) movements.delete(oldest);
  }
}

/** The movement behind a notification's event id, when it is still known. */
export function movementOfEvent(eventId: string): string | undefined {
  return movements.get(eventId);
}
