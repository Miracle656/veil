/**
 * Looking a `name*domain` recipient up BEFORE the user commits to sending.
 *
 * The send screen used to resolve a name only inside submit. It worked, but
 * nothing on screen ever said where `jack*useveilapp.xyz` pointed: the field
 * showed the name, the passkey prompt appeared, the money left. A name is a
 * lookup someone else answers, so the account it currently points at is the
 * thing the sender is actually approving and has to be visible.
 */

import { isFederatedAddress } from './address';
import { resolveFederation } from './federation';

export type NameLookup =
  | { status: 'idle' }
  | { status: 'resolving'; name: string }
  | {
      status: 'resolved';
      name: string;
      accountId: string;
      /** What its server says to write into a payment, so that it is known whose money it is. */
      memo?: { text: string; type: string };
    }
  /** The name server answered: nobody holds this name. */
  | { status: 'not-found'; name: string }
  /** No answer. Says nothing about whether the name exists. */
  | { status: 'unreachable'; name: string };

export const IDLE: NameLookup = { status: 'idle' };

/** True when `value` is something to look up rather than an address. */
export function isLookupCandidate(value: string): boolean {
  return isFederatedAddress(value.trim());
}

/** The memo in a name server's answer, or undefined when it names none. */
function memoOf({ memo, memo_type: type }: { memo?: unknown; memo_type?: unknown }) {
  const text = String(memo ?? '').trim();
  if (!text) return undefined;
  // It should come as text. A long number that did not has lost digits by now, so it is of no kind that can be signed.
  const whole = typeof memo === 'string' || Number.isSafeInteger(memo);
  return { text, type: whole ? String(type ?? 'text') : 'unread' };
}

/** Never throws: every outcome is a state the screen renders. */
export async function lookupName(
  value: string,
  resolve: typeof resolveFederation = resolveFederation,
): Promise<NameLookup> {
  const name = value.trim();
  if (!isFederatedAddress(name)) return IDLE;
  try {
    const record = await resolve(name);
    return { status: 'resolved', name, accountId: record.account_id, memo: memoOf(record) };
  } catch (err) {
    const notFound = err instanceof Error && err.message === 'address not found';
    return { status: notFound ? 'not-found' : 'unreachable', name };
  }
}
