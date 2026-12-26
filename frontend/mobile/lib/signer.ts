/**
 * Resolving the wallet signer.
 *
 * The production wallet derives its signer from the device passkey (PRF key,
 * see `lib/backup.ts`) and never persists a secret. That path needs a native
 * passkey module + dev build and does not run in Expo Go.
 *
 * For testnet testing we run a simpler model: the wallet is a plain Stellar
 * keypair whose secret lives in secure storage ({@link getSignerSecret}). This
 * signer signs transactions directly with that key, so every already-wired flow
 * (send, swap, earn) works end-to-end in Expo Go against testnet. When the
 * passkey/smart-wallet path lands it can take precedence here.
 */

import { Keypair } from '@stellar/stellar-sdk';

import { linkCode as linkCodeOf, linkKey as linkKeyOf } from '../shared/lib/moneyLink';
import { getNetworkName, type VeilNetworkName } from './network';
import type { WalletSigner } from './sendPayment';
import { getSignerSecret } from './walletStore';

export class SignerUnavailableError extends Error {
  constructor(message = 'No wallet key on this device. Create a testnet wallet first.') {
    super(message);
    this.name = 'SignerUnavailableError';
  }
}

/** Build a {@link WalletSigner} from a raw Stellar secret seed. */
export function keypairSigner(secret: string): WalletSigner {
  const kp = Keypair.fromSecret(secret);
  return {
    publicKey: kp.publicKey(),
    sign: (tx) => tx.sign(kp),
  };
}

/**
 * Produce the signer for the active wallet. Reads the stored testnet keypair
 * secret; throws {@link SignerUnavailableError} when none is present.
 */
export async function requireSigner(): Promise<WalletSigner> {
  const secret = await getSignerSecret();
  if (!secret) throw new SignerUnavailableError();
  return keypairSigner(secret);
}

/**
 * The key of the money link that this wallet's spending account made with its
 * transaction `number` (shared/lib/moneyLink.ts), so that the spending key itself does
 * not leave this file. Null without a key, or when the app is on the other network.
 */
export async function linkKey(network: VeilNetworkName, number: string): Promise<Keypair | null> {
  const spending = await spendingOn(network);
  return spending && linkKeyOf(spending, network, number);
}

/** The code that stands in the same link. Whoever has it has the money: only for a link that is shown. */
export async function linkCode(network: VeilNetworkName, number: string): Promise<string | null> {
  const spending = await spendingOn(network);
  return spending && linkCodeOf(spending, network, number);
}

async function spendingOn(network: VeilNetworkName): Promise<Keypair | null> {
  if (getNetworkName() !== network) return null;
  const secret = await getSignerSecret();
  return secret && getNetworkName() === network ? Keypair.fromSecret(secret) : null;
}
