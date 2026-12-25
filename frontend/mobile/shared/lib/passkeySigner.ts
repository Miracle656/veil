/**
 * The spending account's key, for the code copied from the website. That asks for
 * it at once; the app keeps it in the phone's secure store, which answers later.
 * So it is read first, for one action on one network, and forgotten when that ends
 * (services/act.ts).
 */
import { Keypair } from '@stellar/stellar-sdk';

import { getSignerSecret } from '../../lib/walletStore';
import { getNetworkName, type VeilNetworkName } from './network';

let held: { network: VeilNetworkName; key: Keypair } | null = null;

export const NO_SPENDING_KEY_MESSAGE =
  'This phone does not have the key of your spending account, so nothing was sent. Sign in with your passkey first.';

/** The key, while an action holds it, and only on the network it was read for. */
export function getFeePayerKeypair(): Keypair {
  if (!held || held.network !== getNetworkName()) throw new Error(NO_SPENDING_KEY_MESSAGE);
  return held.key;
}

/** Runs `work` with the key of `network`'s spending account at hand. */
export async function withSpendingKey<T>(network: VeilNetworkName, work: (key: Keypair) => Promise<T>): Promise<T> {
  if (held) throw new Error('Veil is still sending something else. Nothing was sent. Wait for it, then try again.');
  const secret = getNetworkName() === network ? await getSignerSecret() : null;
  // The network is held by the caller. Asked again, so that a key is never taken for the other one.
  if (!secret || getNetworkName() !== network) throw new Error(NO_SPENDING_KEY_MESSAGE);
  if (held) throw new Error('Veil is still sending something else. Nothing was sent. Wait for it, then try again.');
  const mine = { network, key: Keypair.fromSecret(secret) };
  held = mine;
  try {
    return await work(mine.key);
  } finally {
    if (held === mine) held = null;
  }
}
