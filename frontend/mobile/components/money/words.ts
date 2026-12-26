/** The words that Send, Receive, Who paid? and Swap share. */
import { figure } from '../../services/send';

/** "5 XLM". */
export const sum = (units: bigint, code: string): string => `${figure(units)} ${code}`;

/** "5 XLM and 2 USDC". */
export function sums(totals: Partial<Record<string, bigint>>): string {
  const each = Object.entries(totals).flatMap(([code, units]) => (units ? [sum(units, code)] : []));
  return each.length < 2 ? each.join('') : `${each.slice(0, -1).join(', ')} and ${each[each.length - 1]}`;
}

/** "1" for the ledger's "1.0000000". */
export const plain = (amount: string): string => (amount.includes('.') ? amount.replace(/\.?0+$/, '') : amount);

const clock = (at: Date) => at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const day = (at: Date) => at.toDateString();

/** "Today, 5:21 PM", "Yesterday, 9:02 AM", "12 Dec, 9:02 AM". */
export function when(at: number, now = Date.now()): string {
  const date = new Date(at);
  if (day(date) === day(new Date(now))) return `Today, ${clock(date)}`;
  if (day(date) === day(new Date(now - 86_400_000))) return `Yesterday, ${clock(date)}`;
  return `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(date.getFullYear() !== new Date(now).getFullYear() && { year: 'numeric' }) })}, ${clock(date)}`;
}

/** For the middle of a sentence: "at 5:21 PM", "yesterday at 9:02 AM", "on 12 Dec". */
export function whenInWords(at: number, now = Date.now()): string {
  const date = new Date(at);
  if (day(date) === day(new Date(now))) return `at ${clock(date)}`;
  if (day(date) === day(new Date(now - 86_400_000))) return `yesterday at ${clock(date)}`;
  return `on ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(date.getFullYear() !== new Date(now).getFullYear() && { year: 'numeric' }) })}`;
}
