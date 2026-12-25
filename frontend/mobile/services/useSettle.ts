/**
 * While something was sent and nobody knows yet whether it went through, asks the
 * network every few seconds. `ended` hears once what became of it. Until then a
 * screen offers nothing else to send.
 */
import { useEffect, useRef } from 'react';

import type { Ticket } from './act';

export type Became = 'went-through' | 'did-not';

/** For what no service keeps, such as test money on its way: it is over once it can no longer go through. */
export const untilOver = (until: number | null, asked = Date.now()) => async (): Promise<'not-yet' | 'nothing'> =>
  Date.now() < (until === null ? asked + 60_000 : (until + 15) * 1000) ? 'not-yet' : 'nothing';

export function useSettle(ticket: Ticket | null, waiting: string | null, settle: (ticket: Ticket) => Promise<Became | 'not-yet' | 'nothing'>, ended: (became: Became | 'nothing') => void, every = 4_000): void {
  const last = useRef({ ticket, settle, ended });
  useEffect(() => {
    last.current = { ticket, settle, ended };
  });
  useEffect(() => {
    if (!waiting) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let here = true;
    const ask = async () => {
      const { ticket: of, settle: look } = last.current;
      const became = of ? await look(of).catch(() => 'not-yet' as const) : 'not-yet';
      if (!here) return;
      if (became === 'not-yet') timer = setTimeout(() => void ask(), every);
      else last.current.ended(became);
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [waiting, every]);
}
