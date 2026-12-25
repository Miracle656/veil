/**
 * The passkey prompt before something is sent, for the code copied from the
 * website: the app's own (lib/passkey.ts). Whoever runs the action can hear when
 * the prompt opens and when it was answered (services/act.ts).
 */
import { requirePasskey as ask } from '../../lib/passkey';
import { noAccountMessage } from './horizonError';
import {
  PASSKEY_CANCELLED_MESSAGE,
  PASSKEY_REFUSED_MESSAGE,
  PasskeyCeremonyError,
  classifyPasskeyError,
  passkeyFailureMessage,
} from './passkeyOutcome';

type Heard = (is: 'asked' | 'approved') => void;
let heard: Heard | null = null;

/** Tells `listener` of each prompt until the function it gives is called. One action runs at a time (services/act.ts). */
export function hearPasskey(listener: Heard): () => void {
  heard = listener;
  return () => {
    if (heard === listener) heard = null;
  };
}

/** Says that a prompt opened or was answered, for one that is not this file's own (shared/lib/v2/passkey.ts). */
export const tellPasskey = (is: 'asked' | 'approved'): void => heard?.(is);

/** Asks for the passkey. Throws a PasskeyCeremonyError when the prompt is closed or refused. */
export async function requirePasskey(): Promise<void> {
  heard?.('asked');
  await ask();
  heard?.('approved');
}

/** A sentence for what stopped a passkey prompt, or whatever else was thrown. */
export function passkeyErrorMessage(err: unknown): string {
  if (err instanceof PasskeyCeremonyError) return err.message;
  const outcome = classifyPasskeyError(err);
  if (outcome === 'cancelled') return PASSKEY_CANCELLED_MESSAGE;
  if (outcome === 'refused') return passkeyFailureMessage(err) ?? PASSKEY_REFUSED_MESSAGE;
  const message = (err as { message?: unknown } | null | undefined)?.message;
  const said = typeof message === 'string' ? message : typeof err === 'string' ? err : '';
  return noAccountMessage(said) ?? (said || 'Something went wrong. Please try again.');
}
