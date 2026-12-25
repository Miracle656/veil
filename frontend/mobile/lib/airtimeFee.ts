/**
 * Airtime without Veil's own fee, until 31 December 2026.
 *
 * It was promised in public, so it holds to the end of that day by the phone's
 * clock and then ends by itself. It covers Veil's fee and nothing else: the
 * airtime costs what it costs. The airtime screen reads this once per visit
 * and gives the same answer to the preview and to the payment.
 */
export function isAirtimeFeeFree(now: Date = new Date()): boolean {
  return now.getFullYear() === 2026 && now.getMonth() === 11;
}

/** The one line on the airtime screen. */
export const AIRTIME_FEE_FREE_LINE = 'No Veil fee on airtime until 31 December.';

/** The value beside "Veil fee" on the confirmation. */
export const AIRTIME_FEE_FREE_VALUE = 'None until 31 December';
