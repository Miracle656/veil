import AsyncStorage from '@react-native-async-storage/async-storage';
import { Buffer } from 'buffer';

import { computeWalletAddress } from '../../../sdk/src/utils';
import { NETWORKS, getNetwork } from './network';
import { getPasskeyPublicKey, getSignerSecret, getWalletAddress, setWalletAddress } from './walletStore';
import { writeBreadcrumbs } from './walletBreadcrumbs';

/**
 * One-shot repair for wallets whose C-address was derived with the WRONG
 * network parameters: the SDK's config used to freeze to testnet before the
 * network override hydrated, so a mainnet registration computed its address
 * from the testnet factory + passphrase. The passkey and fee-payer are fine —
 * only the address label is wrong — so recompute it from the stored passkey
 * public key against the LIVE factory/passphrase and re-persist everywhere.
 *
 * Only that case. The key on this phone says what the address is only when it is the
 * wallet's FIRST passkey: a wallet opened with another of its passkeys, or brought
 * back, has an address that comes from a key this phone never saw. So the stored
 * address has to be the very one that this key gives with the other network's
 * parameters; whatever else it is, it is left alone.
 *
 * Returns the correct address (repaired or already-correct), or null when the
 * wallet/pubkey isn't available.
 */
let repairAttempted = false;
export async function ensureCorrectWalletAddress(): Promise<string | null> {
  const stored = await getWalletAddress().catch(() => null);
  if (!stored || !stored.startsWith('C')) return stored;
  if (repairAttempted) return stored;
  repairAttempted = true;

  try {
    const pkHex =
      (await getPasskeyPublicKey().catch(() => null)) ||
      (await AsyncStorage.getItem('invisible_wallet_public_key').catch(() => null));
    if (!pkHex || !/^[0-9a-fA-F]{130}$/.test(pkHex)) return stored;

    const net = getNetwork();
    if (!net.factoryContractId) return stored;
    const key = new Uint8Array(Buffer.from(pkHex, 'hex'));
    const other = net.name === 'mainnet' ? NETWORKS.testnet : NETWORKS.mainnet;
    if (!other.factoryContractId || stored !== computeWalletAddress(other.factoryContractId, key, other.networkPassphrase)) return stored;
    const correct = computeWalletAddress(net.factoryContractId, key, net.networkPassphrase);

    // Re-persist: secure store, the SDK's AsyncStorage mirror, and the
    // on-chain breadcrumbs (so sign-in finds the corrected address).
    await setWalletAddress(correct);
    await AsyncStorage.setItem('invisible_wallet_address', correct).catch(() => undefined);
    const secret = await getSignerSecret().catch(() => null);
    if (secret) {
      void writeBreadcrumbs(secret, correct, key).catch(() => undefined);
    }
    console.warn(`[walletRepair] corrected wallet address ${stored.slice(0, 8)}… → ${correct.slice(0, 8)}…`);
    return correct;
  } catch {
    return stored;
  }
}
