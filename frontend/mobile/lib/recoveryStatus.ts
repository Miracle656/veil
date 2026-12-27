import type { FeePayerSource } from './feePayerSource';
import type { MoveRefusal } from './feePayerMove';
import type { PrfOutcome } from './prfOutcome';
import type { StaysBehind } from '../services/staysBehind';

export type PrfRecoveryState =
  | 'unverified'
  | 'ready'
  | 'missing'
  | 'funded'
  /** Recorded at creation: the passkey gave no PRF secret and a random fee payer was used. */
  | 'random'
  /** Recorded: the fee payer derives from the passkey's non-secret credential ID (pre-PRF scheme). */
  | 'legacy'
  /** A keypair-mode testnet wallet: there is no passkey to recover from. */
  | 'keypair'
  | MoveRefusal
  | StaysBehind
  | Exclude<PrfOutcome, 'ok'>;

export const MOVE_REFUSAL_REASONS: readonly MoveRefusal[] = [
  'destination-reserve',
  'too-little-for-fee',
  'pool-shares',
  'open-offers',
  'frozen-asset',
  'sponsorship',
  'too-many-assets',
  'no-destination-key',
] as const;

export function isMoveRefusal(state: string): state is MoveRefusal {
  return (MOVE_REFUSAL_REASONS as readonly string[]).includes(state);
}

const STAYS_BEHIND: readonly StaysBehind[] = ['lent-out', 'open-position', 'soroswap-shares', 'deposit-addresses', 'money-links', 'not-read'];
/** Something has to be taken out first, or could not be read: then the same check is made again. */
export const isStaysBehind = (state: string): state is StaysBehind => (STAYS_BEHIND as readonly string[]).includes(state);

/** The key of the spending account is on this phone alone, as far as is known. A recovery file does not hold it, so saving that key comes first. */
export const keyIsOnlyHere = (state: PrfRecoveryState): boolean => state === 'random' || state === 'unsupported' || state === 'missing' || isFailedMove(state) || isStaysBehind(state);

export function isFailedMove(state: PrfRecoveryState): boolean {
  return state === 'funded' || isMoveRefusal(state);
}

/**
 * Seed the PRF state from the record the create path writes (#1178, the same
 * record the fee-payer screen shows). This answers "is this wallet PRF-backed?"
 * without prompting the authenticator; only a wallet set up before the record
 * existed stays `unverified` and needs the one-prompt check.
 */
export function prfStateFromSource(source: FeePayerSource | null | undefined): PrfRecoveryState {
  switch (source) {
    case 'prf':
      return 'ready';
    case 'random':
      return 'random';
    case 'credential-id':
      return 'legacy';
    case 'keypair':
      return 'keypair';
    default:
      return 'unverified';
  }
}

export type RecoveryStatusInput = {
  walletAddress: string | null;
  signerSecret: string | null;
  prf: PrfRecoveryState;
  backupLastExportedAt: number | null;
  recoveryServerCount: number;
  /**
   * Consecutive failed passkey checks this session.
   *
   * The screen already stops asking after two — it replaces the prompt with a
   * panel saying checking again will not help. This row did not know that and
   * kept saying "Try again" beside it, so the same screen gave two opposite
   * instructions about the same button.
   */
  prfFailedChecks?: number;
  /** Shortfall in XLM when the move was refused for want of it. */
  moveShortfallXlm?: number;
};
export type RecoveryMechanism = {
  key: 'prf' | 'backup' | 'servers';
  label: string;
  ready: boolean;
  needsCheck?: boolean;
  action: string;
  detail?: string;
};
export type RecoveryStatus = {
  mechanisms: RecoveryMechanism[];
  readyCount: number;
  overall: 'none' | 'partial' | 'full';
  summary: string;
};

/** Said wherever the passkey cannot make the key of the spending account. */
export const SAVE_ITS_KEY = 'Save the key of your spending account first. A recovery file finds this wallet again, but not the money in that account.';

const NOTHING_MOVED = 'Nothing was changed, and your money is where it was.';

/**
 * What the PRF row says, in consequences rather than mechanism (#1178): what
 * still works, what does not, and what to do about it. Never any key material.
 */
function prfDetail(
  hasWallet: boolean,
  prf: PrfRecoveryState,
  exhausted = false,
  shortfallXlm?: number,
): string {
  if (!hasWallet) return 'Set up a wallet to check its recovery options.';
  // Past the screen's own retry threshold, pointing at the passkey again is
  // advice it has already stopped believing. Point at the backup instead.
  if (exhausted && (prf === 'failed' || prf === 'cancelled' || prf === 'unverified')) {
    return `This passkey cannot restore the wallet by itself. ${SAVE_ITS_KEY}`;
  }
  switch (prf) {
    case 'ready':
      return 'Your passkey alone restores this wallet on a new phone.';
    case 'unverified':
      return 'Not checked yet. Ask your passkey once, and it says whether it can restore this wallet by itself.';
    case 'cancelled':
      return 'The question got no answer. You can try again.';
    case 'failed':
      return 'Could not check this passkey. Try again.';
    case 'random':
      // This used to promise a repair "only while the fee payer is still
      // unfunded". The repair now moves the balance across, so a funded
      // account is the case it exists for, not the case it refuses.
      return 'Your passkey could not make the key of your spending account when this wallet was set up, so that account lives only on this phone and its money would be lost with it. Check again: if your passkey can do it now, Veil moves everything in that account to one your passkey can restore.';
    case 'legacy':
      return 'Your passkey restores this wallet, but the key of its spending account is made in an old way that somebody else could work out. Keep only a little money in that account.';
    case 'keypair':
      return 'This wallet is a bare key and has no passkey. Save its secret key: it is the only way back.';
    case 'too-little-for-fee':
    case 'destination-reserve': {
      const amount = shortfallXlm && shortfallXlm > 0 ? shortfallXlm : 1;
      return `Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was. Your spending account needs about ${amount} more XLM before it can be moved. Send it to your spending address, then press the check again.`;
    }
    case 'pool-shares':
      return 'Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was. It holds liquidity pool shares, which cannot be moved automatically. Withdraw your pool shares, then press the check again.';
    case 'open-offers':
      return 'Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was. It has open trading offers that lock its balance. Cancel your open offers, then press the check again.';
    case 'frozen-asset':
      return 'Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was. An asset issuer has frozen one of its trustlines, so it cannot be transferred. Contact the asset issuer or save your spending key.';
    case 'sponsorship':
      return 'Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was. It is involved in account or entry sponsorship. Remove any active sponsorships, then press the check again.';
    case 'too-many-assets':
      return 'Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was. It holds more assets than can be moved in a single transaction. Consolidate or send some assets to another account, then press the check again.';
    case 'no-destination-key':
      return 'Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was. The destination account key was not available to establish required trustlines. Save your spending key to protect your funds.';
    case 'lent-out':
      return `Some of your money is lent out from your spending account, and only this account can take it out. ${NOTHING_MOVED} Open Yield in DeFi and take it out, then check again.`;
    case 'open-position':
      return `Your spending account has a position open in Perps, or a trade that is not confirmed yet. ${NOTHING_MOVED} Close it, then check again.`;
    case 'soroswap-shares':
      return `Your spending account has a share in a Soroswap pool, and only this account can take it out. ${NOTHING_MOVED} Take it out at Soroswap, then check again.`;
    case 'deposit-addresses':
      return `You gave out deposit addresses that pay your spending account. ${NOTHING_MOVED} Tell people that they change, and take them off your list under Who paid, then check again.`;
    case 'money-links':
      return `Money waits in a link that you made, and only this account can take it back. ${NOTHING_MOVED} Take it back under Money links, or wait until somebody takes it, then check again.`;
    case 'not-read':
      return `Veil could not see whether some of your money is lent out or in a pool, and moving the account would leave that behind. ${NOTHING_MOVED} Check again in a moment.`;
    case 'funded':
      return 'Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was. It still lives only on this phone. Save its key here. A recovery file does not include that key.';
    case 'unsupported':
      return 'Your password manager cannot give the part that finds this wallet on another phone. Everything on this phone keeps working. ' + SAVE_ITS_KEY;
    default:
      return `Your passkey cannot restore this wallet by itself. ${SAVE_ITS_KEY}`;
  }
}

/** Derive the honest recovery summary without prompting the authenticator. */
export function deriveRecoveryStatus(input: RecoveryStatusInput): RecoveryStatus {
  const hasWallet = !!input.walletAddress && !!input.signerSecret;
  // Two failures in a row is the screen's own threshold for giving up on the
  // passkey, so past it this stops offering a check it does not believe in.
  const exhausted = (input.prfFailedChecks ?? 0) >= 2;
  const needsPrfCheck =
    !exhausted &&
    (input.prf === 'unverified' ||
    input.prf === 'cancelled' ||
    input.prf === 'failed' ||
    // A recorded random fee payer is repairable in place while unfunded, and
    // the repair *is* the check (retryRecoveryBinding) — offer it.
    input.prf === 'random' ||
    isStaysBehind(input.prf));
  const mechanisms: RecoveryMechanism[] = [
    {
      key: 'prf',
      label: 'Passkey recovery',
      // 'legacy' recovers from the passkey too — weakly, which the detail says.
      ready: hasWallet && (input.prf === 'ready' || input.prf === 'legacy'),
      needsCheck: hasWallet && needsPrfCheck,
      action:
        input.prf === 'random'
          ? 'Repair with passkey'
          : isFailedMove(input.prf)
            ? 'Save spending key'
            : needsPrfCheck
              ? 'Check passkey'
              : keyIsOnlyHere(input.prf) || exhausted
                ? 'Save spending key'
                : 'Create an encrypted backup',
      detail: prfDetail(hasWallet, input.prf, exhausted, input.moveShortfallXlm),
    },
    {
      key: 'backup',
      label: 'Encrypted backup',
      ready: hasWallet && input.backupLastExportedAt !== null,
      action: 'Create a backup',
    },
    {
      key: 'servers',
      label: 'Recovery servers',
      ready: hasWallet && input.recoveryServerCount > 0,
      action: 'Configure recovery servers',
    },
  ];
  const readyCount = mechanisms.filter((mechanism) => mechanism.ready).length;
  const overall = readyCount === mechanisms.length ? 'full' : readyCount > 0 ? 'partial' : 'none';
  return {
    mechanisms,
    readyCount,
    overall,
    summary: `${readyCount} of ${mechanisms.length} recovery mechanisms ready`,
  };
}
