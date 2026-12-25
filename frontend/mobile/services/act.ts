/**
 * Doing something with money: what every service sends goes through here.
 *
 * A ticket says which network and which spending account the person was looking at.
 * Both are compared with what the app has now, the network is then held until the
 * action has ended (lib/network.ts), and the key is read for that network alone
 * (shared/lib/passkeySigner.ts). So what was shown for one network is never paid on
 * the other. One action runs at a time.
 */
import { holdNetwork, learnNetwork, networkIsKnown, type VeilNetworkName } from '../lib/network';
import { PasskeyCeremonyError } from '../lib/passkeyOutcome';
import { NETWORK_UNKNOWN_MESSAGE, getNetworkName } from '../shared/lib/network';
import { hearPasskey } from '../shared/lib/passkeyAuth';
import { withSpendingKey } from '../shared/lib/passkeySigner';
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';
import { forgetReads } from './lastRead';
import { say } from './say';

/** What the person was looking at when they pressed the button. Every quote carries one. */
export interface Ticket {
  network: VeilNetworkName;
  /** The spending account, G…. */
  account: string;
}

/** How an action ended. */
export type Ended<T = undefined> =
  /** It is in a ledger. `hash` is null when several things were sent, or Veil's server did not name it. */
  | { is: 'sent'; network: VeilNetworkName; hash: string | null; link: string | null; value: T }
  /** It was sent, and nobody knows yet whether it went through. Never offer to send it again before that is known. */
  | { is: 'unknown'; network: VeilNetworkName; hash: string | null; link: string | null; until: number | null; message: string }
  /** The person closed the passkey prompt. Not an error: go back to the ticket. */
  | { is: 'cancelled'; message: string }
  /** Nothing moved, and why. */
  | { is: 'refused'; message: string };

/** An action from the button to its end. `passkey`: the phone is asking for it now. */
export type Doing<T = undefined> = { is: 'checking' } | { is: 'passkey' } | { is: 'sending' } | Ended<T>;

export type Told<T = undefined> = (doing: Doing<T>) => void;

export const OTHER_NETWORK = 'The app is on another network than this was for, so nothing was sent. Look at it again, then try once more.';
export const OTHER_ACCOUNT = 'Your spending account has changed since this was shown, so nothing was sent. Look at it again, then try once more.';

/** Where a person can look at a transaction. */
export const linkTo = (network: VeilNetworkName, hash: string | null): string | null =>
  hash ? `https://stellar.expert/explorer/${network === 'mainnet' ? 'public' : 'testnet'}/tx/${hash}` : null;

type Sent<T> = { hash: string | null; value: T };

/** Holds the network that `ticket` is for while `work` runs. Throws, with nothing sent, when the app is on the other one. */
export async function onItsNetwork<T>(network: VeilNetworkName, work: () => Promise<T>): Promise<T> {
  await learnNetwork();
  if (!networkIsKnown()) throw new Error(NETWORK_UNKNOWN_MESSAGE);
  const hold = holdNetwork('payment');
  try {
    if (getNetworkName() !== network) throw new Error(OTHER_NETWORK);
    return await work();
  } finally {
    // What the cards read before this is not true any more.
    forgetReads();
    hold.release();
  }
}

/** What `error` means for the person who pressed the button. */
export function endOf(error: unknown, network: VeilNetworkName, words: (error: unknown) => string = say): Ended<never> {
  if (error instanceof UnconfirmedTransactionError) {
    return { is: 'unknown', network, hash: error.hash || null, link: linkTo(network, error.hash), until: error.validUntil, message: UNCONFIRMED_MESSAGE };
  }
  if (error instanceof PasskeyCeremonyError && error.outcome === 'cancelled') return { is: 'cancelled', message: error.message };
  // What it was in the library's own words is for whoever builds the app, never for a screen.
  if (__DEV__) console.warn('[services]', error);
  return { is: 'refused', message: words(error) };
}

/**
 * Runs `work` for what `ticket` was, with the spending account's key at hand, and
 * tells `told` each step. Never throws. `work` asks for the passkey itself
 * (shared/lib/passkeyAuth.ts), after its own checks.
 */
export async function act<T>(
  ticket: Ticket,
  told: Told<T>,
  work: () => Promise<Sent<T>>,
  words?: (error: unknown) => string,
): Promise<Ended<T>> {
  const { network, account } = ticket;
  let ended: Ended<T>;
  told({ is: 'checking' });
  try {
    ended = await onItsNetwork(network, () =>
      withSpendingKey(network, async (key): Promise<Ended<T>> => {
        if (key.publicKey() !== account) throw new Error(OTHER_ACCOUNT);
        const stop = hearPasskey((is) => told({ is: is === 'asked' ? 'passkey' : 'sending' }));
        try {
          const { hash, value } = await work();
          return { is: 'sent', network, hash, link: linkTo(network, hash), value };
        } finally {
          stop();
        }
      }),
    );
  } catch (error) {
    ended = endOf(error, network, words);
  }
  told(ended);
  return ended;
}
