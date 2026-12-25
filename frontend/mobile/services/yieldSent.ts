/**
 * Something sent from Yield that the network did not confirm: kept on this phone until
 * it says what became of it, so that nobody sends it twice. A move between places has
 * its own (shared/lib/yield/unfinished.ts).
 */
import { localStorage } from '../shared/lib/onPhone';
import { sentOutcome } from '../shared/lib/yield/move';
import type { Ended, Ticket } from './act';
import { readingAndKeeping } from './read';

export interface SentFromYield {
  hash: string;
  link: string | null;
  /** The last moment it can go through, in Unix seconds. Null when that is not known. */
  until: number | null;
  /** What it was: "Putting 4.00 USDC into TestnetV2". */
  what: string;
}

const keyOf = ({ network, account }: Ticket) => `veil_yield_sent:${network}:${account}`;

export function sentFromYield(ticket: Ticket): SentFromYield | null {
  try {
    const { hash, link, until, what } = (JSON.parse(localStorage.getItem(keyOf(ticket)) ?? 'null') ?? {}) as Record<string, unknown>;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) || typeof what !== 'string') return null;
    return { hash, link: typeof link === 'string' ? link : null, until: typeof until === 'number' ? until : null, what };
  } catch {
    return null;
  }
}

/** Keeps `ended` when it is not known, and gives it. Anything else is not kept. */
export function keepIfUnknown(ticket: Ticket, what: string, ended: Pick<Ended<unknown>, 'is'>): SentFromYield | null {
  const { is, hash, link, until } = ended as Extract<Ended<unknown>, { is: 'unknown' }>;
  if (is !== 'unknown' || !hash) return null;
  const sent = { hash, link, until, what };
  try {
    localStorage.setItem(keyOf(ticket), JSON.stringify(sent));
  } catch {
    // The phone keeps nothing now: the screen still has it.
  }
  return sent;
}

export const forgetSent = (ticket: Ticket): void => localStorage.removeItem(keyOf(ticket));

/** Asks the network about it, and forgets it once that is known. `cannot-say`: it did not answer, or remembers no longer. */
export function settleSent(ticket: Ticket, sent: SentFromYield): Promise<'went-through' | 'did-not' | 'not-yet' | 'cannot-say'> {
  return readingAndKeeping(async () => {
    const outcome = await sentOutcome({ hash: sent.hash, validUntil: sent.until });
    if (outcome === 'unknown') return 'cannot-say';
    if (outcome !== 'not-yet' && sentFromYield(ticket)?.hash === sent.hash) forgetSent(ticket);
    return outcome;
  });
}
