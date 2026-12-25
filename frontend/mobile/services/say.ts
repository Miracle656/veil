/**
 * A sentence for whatever was thrown. The shared code throws sentences that a
 * person can act on; what a library or the network says of itself is not one, and
 * is never shown.
 */
import { horizonErrorMessage } from '../shared/lib/horizonError';
import { passkeyErrorMessage } from '../shared/lib/passkeyAuth';

export const NO_ANSWER = 'Stellar did not answer just now. Check your connection, then try again in a moment.';
export const SOMETHING_WRONG = 'That did not work just now. Try again in a moment.';

const NO_CONNECTION = /network request failed|failed to fetch|network error|timeout|timed out|aborted|no answer in time|status code (408|429|5\d\d)|answered (408|429|5\d\d)/i;
const NOT_A_SENTENCE = /HostError|Error\(\w+,|status code|is not a function|undefined|null|JSON|XDR|\bat \w+ \(|[{}]/;

/** What to say of `error`. Nothing is said about whether something was sent: that is for whoever sends (services/act.ts). */
export function say(error: unknown): string {
  const horizon = horizonErrorMessage(error);
  if (horizon) return horizon;
  const words = passkeyErrorMessage(error);
  if (NO_CONNECTION.test(words) && !/[.]$/.test(words)) return NO_ANSWER;
  if (NOT_A_SENTENCE.test(words)) return SOMETHING_WRONG;
  return /[.!?]$/.test(words) ? words : `${words}.`;
}
