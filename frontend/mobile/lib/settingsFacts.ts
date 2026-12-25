/**
 * What stands at the end of the rows of Settings: how many passkeys, how many ways
 * back. Each is read here and nowhere else, and one that could not be read is null, so
 * the row says nothing and not something wrong.
 */
import { getLastBackupExportedAt } from './backupFile';
import { isWalletDeployed } from './contractSpend';
import { getFeePayerInfo } from './feePayerSource';
import { listRecoveryServerUrls } from './recovery';
import { deriveRecoveryStatus, prfStateFromSource } from './recoveryStatus';
import { walletKind } from './secretExport';
import { readSigners } from './signers';
import { getPasskeyId, getSignerSecret, getWalletAddress } from './walletStore';

/** "1", "2", "None" for a wallet that is a bare key, or null. */
export async function passkeyCount(): Promise<string | null> {
  const address = await getWalletAddress();
  if (!address) return null;
  if (walletKind(address) === 'keypair') return 'None';
  try {
    // Before its first payment a wallet is not on the ledger, and has the one passkey that made it.
    if (!(await isWalletDeployed(address))) return (await getPasskeyId()) ? '1' : null;
    return String((await readSigners(address)).length);
  } catch {
    return null;
  }
}

/** "1 of 3", or that the key of the spending account is on this phone alone, which no other way back holds; or null. It asks nobody: what is known on this phone. */
export async function waysBack(): Promise<string | null> {
  try {
    const [walletAddress, signerSecret, backupLastExportedAt, servers, payer] = await Promise.all([
      getWalletAddress(),
      getSignerSecret(),
      getLastBackupExportedAt(),
      listRecoveryServerUrls(),
      getFeePayerInfo().catch(() => null),
    ]);
    // A bare key has one way back, and whether it was written down nobody can read here.
    if (!walletAddress || walletKind(walletAddress) === 'keypair') return null;
    if (payer?.source === 'random') return 'Its key is only here';
    const { readyCount, mechanisms } = deriveRecoveryStatus({
      walletAddress,
      signerSecret,
      prf: prfStateFromSource(payer?.source),
      backupLastExportedAt,
      recoveryServerCount: servers.length,
    });
    return `${readyCount} of ${mechanisms.length}`;
  } catch {
    return null;
  }
}
