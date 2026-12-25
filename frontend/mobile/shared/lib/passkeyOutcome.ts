/** The app's own (lib/passkeyOutcome.ts), so that there is one PasskeyCeremonyError to tell a closed prompt by. */
export {
  PASSKEY_CANCELLED_MESSAGE,
  PASSKEY_REFUSED_MESSAGE,
  PasskeyCeremonyError,
  classifyPasskeyError,
  isPasskeyCancellation,
  passkeyFailureMessage,
  toPasskeyCeremonyError,
} from '../../lib/passkeyOutcome';
