/**
 * Which kinds of money have a wallet on this phone. Test money and real money each have
 * a wallet of their own, and nearly always there is only one of the two. The app is
 * never left on the one that has none: it would look as if the wallet were gone.
 */
import { getNetworkName, learnNetwork, networkIsKnown, setNetwork, type VeilNetworkName } from './network';
import { getPendingRecovery } from './recovery';
import { hasSecureItem, SecureKey } from './storage';

export const otherNetwork = (network: VeilNetworkName): VeilNetworkName => (network === 'mainnet' ? 'testnet' : 'mainnet');

/** Whether there is a wallet for `network` that can sign. Rejects when the phone could not say. */
export async function walletOn(network: VeilNetworkName): Promise<boolean> {
  const has = (key: SecureKey) => hasSecureItem(network === 'mainnet' ? `${key}_mainnet` : key);
  const [address, passkey, secret] = await Promise.all([has(SecureKey.walletAddress), has(SecureKey.passkeyId), has(SecureKey.signerSecret)]);
  return address && (passkey || secret);
}

/**
 * When the money that is chosen has no wallet and the other has one, goes there. Not
 * while recovery servers are giving back the wallet for the money that is chosen.
 *
 * `here`: this money has a wallet. `back`: it had none, and the app is on the other one
 * now. `none`: there is no wallet for either. Rejects when the phone could not say:
 * then nothing is changed.
 */
export async function toTheWalletThereIs(): Promise<'here' | 'back' | 'none'> {
  const now = await learnNetwork();
  // Not knowing the choice is no reason to make one.
  if (!networkIsKnown() || (await walletOn(now))) return 'here';
  const other = otherNetwork(now);
  const awaited = await getPendingRecovery();
  if (awaited && awaited.network !== other) return 'here';
  if (!(await walletOn(other))) return 'none';
  if (getNetworkName() !== now) return 'here';
  await setNetwork(other);
  return 'back';
}
