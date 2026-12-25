/**
 * The agent's test wallet, for as long as the app is open. It lives in memory and
 * nowhere else: when the app closes, the wallet and the agent's key are gone, and the
 * screen says so. It is kept here, not in a screen, because a card of the deck forgets
 * its screen when it is put back, and Home and the Agent tab say what is left.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { useRead } from '../../services/useRead';
import { readVisit, type Refusal, type Visit, type VisitNow } from '../../services/agent';

/** The last thing the agent did, and what the wallet said to it. */
export type Said = {
  tone: 'good' | 'bad' | 'quiet';
  words: string;
  link?: string | null;
  /** Why the wallet said no. The screen shows where that can be looked up. */
  refusal?: Refusal;
};
/** A payment nobody has an answer for yet: what the shop had before it, and until when it may still come in. */
export type Unsure = { shop: string; address: string; had: number | null; until: number };

export type Kept = { visit: Visit | null; seen: VisitNow | null; said: Said | null; unsure: Unsure | null };

const NOTHING: Kept = { visit: null, seen: null, said: null, unsure: null };
let kept: Kept = NOTHING;
const heard = new Set<() => void>();

export const getKept = (): Kept => kept;
/** Changes what is kept. Only what is named. */
export function keep(next: Partial<Kept>): void {
  kept = { ...kept, ...next };
  heard.forEach((f) => f());
}
export const forgetVisit = (): void => keep(NOTHING);

const listen = (f: () => void) => {
  heard.add(f);
  return () => void heard.delete(f);
};
export const useKept = (): Kept => useSyncExternalStore(listen, getKept, getKept);

/** Whether the agent has a key now. */
export const hasKey = ({ visit }: Pick<Kept, 'visit'>): boolean => !!visit?.key && !visit.key.removed;

/** Amounts here are small: 2, 2.5. Never 2.0000001. */
export const xlm = (amount: number): string => String(Math.round(amount * 100) / 100);

/** What the wallet said, for the note under the shops. */
export function refusedWords(refusal: Refusal, shop: string | null, limitXlm: number): string {
  switch (refusal) {
    case 'not-listed':
      return `Refused by the wallet. ${shop ?? 'This address'} is not on your list.`;
    case 'over-limit':
      return `Refused by the wallet. Paying ${shop ?? 'this'} would pass ${limitXlm} XLM a day.`;
    case 'wrong-key':
      return 'Refused by the wallet. The agent’s key can only pay. Only your passkey changes the list.';
    case 'no-key':
      return 'Refused by the wallet. The agent has no key any more.';
  }
}

/**
 * What the agent may still spend today, for the strip on Home and the Agent tab:
 * "2 of 4 XLM". Null without a key, and while it was not read: then say nothing.
 */
export function leftToday(now: Kept): { left: string; of: string } | null {
  const limits = hasKey(now) ? now.seen?.limits : null;
  return limits ? { left: xlm(limits.leftXlm), of: xlm(limits.limitXlm) } : null;
}
/** The end of the strip "Agent limits" in the deck, or undefined. */
export function useAgentFact(): string | undefined {
  const left = leftToday(useKept());
  return left ? `${left.left} of ${left.of} XLM left` : undefined;
}

/** Reads the test wallet: at once, after everything that was done (`again`), and more often while a payment is not known. */
export function useVisitRead(on: boolean, pause = false) {
  const { visit, unsure } = useKept();
  const read = useCallback(async () => (visit ? readVisit(visit) : null), [visit]);
  const now = useRead(on && visit ? read : null, { every: unsure ? 6_000 : 60_000, pause });
  const value = now.is === 'ready' ? now.value : null;
  useEffect(() => {
    if (!value) return;
    const { unsure: open } = kept;
    if (!open) return keep({ seen: value });
    const has = value.received[open.address];
    if (has !== undefined && open.had !== null && has > open.had) {
      keep({ seen: value, unsure: null, said: { tone: 'good', words: `It went through. ${open.shop} got its 1 XLM.` } });
    } else if (has !== undefined && Date.now() > open.until) {
      keep({ seen: value, unsure: null, said: { tone: 'quiet', words: `It did not go through. Nothing came in at ${open.shop}.` } });
    } else keep({ seen: value });
  }, [value]);
  return now;
}
