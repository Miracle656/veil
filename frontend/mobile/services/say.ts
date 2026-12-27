/**
 * A sentence for whatever was thrown. The shared code throws sentences that a
 * person can act on; what a library or the network says of itself is not one, and
 * is never shown.
 */
import { horizonErrorMessage, isHorizonBusy } from '../shared/lib/horizonError';
import { passkeyErrorMessage } from '../shared/lib/passkeyAuth';
import { NetworkError, NotFoundError } from '@stellar/stellar-sdk';
import { translateNetworkError } from '../lib/networkErrors';

export const NO_ANSWER = 'Stellar did not answer just now. Check your connection, then try again in a moment.';
export const SOMETHING_WRONG = 'That did not work just now. Try again in a moment.';

const NO_CONNECTION = /network request failed|failed to fetch|network error|timeout|timed out|aborted|no answer in time|^unknown$|status code (408|429|5\d\d)|answered (408|429|5\d\d)/i;
const NOT_A_SENTENCE = /HostError|Error\(\w+,|status code|is not a function|undefined|null|JSON|XDR|\bat \w+ \(|[{}]/;
/** Its letters can be any, also "XDR". */
const ADDRESS = /\b[A-Z2-7]{56,}\b/g;

/** What to say of `error`. Nothing is said about whether something was sent: that is for whoever sends (services/act.ts). */
export function say(error: unknown): string {
  const horizon = horizonErrorMessage(error);
  if (horizon) return horizon;
  // Whoever sends says in a sentence that nothing was sent, and that stays.
  if (isHorizonBusy(error) && !/[.]$/.test((error as Error).message)) return 'Stellar is asked too often just now. Try again in a minute.';
  const words = passkeyErrorMessage(error);
  // Horizon was too busy, or down: on a phone the SDK has no words for that.
  if (error instanceof NetworkError && !(error instanceof NotFoundError)) return NO_ANSWER;
  const said = translateNetworkError(words);
  if (NO_CONNECTION.test(said) && !/[.]$/.test(said)) return NO_ANSWER;
  if (NOT_A_SENTENCE.test(said.replace(ADDRESS, ''))) return SOMETHING_WRONG;
  return /[.!?]$/.test(said) ? said : `${said}.`;
}
