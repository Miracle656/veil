import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button, Field, Note, short, Words } from './kit';
import { BackupError, BackupTamperError } from '../lib/backup';
import {
  pickBackupFile,
  restoreFromFile,
  type PickedBackupFile,
  type RestoreResult,
} from '../lib/backupFile';
import {
  restoreBackupWithSignerCheck,
  type BackupRestoreResult,
} from '../lib/backupRestore';

export type RestorePanelResult = RestoreResult | BackupRestoreResult;

type Props = {
  /**
   * When `true` (default, used on the sign-in screen), the passkey on this
   * device must verify against the restored wallet's on-chain signer set —
   * the same check V191 introduces for address sign-in. A backup proves what
   * the wallet *was*, not that this device can sign for it, so a mismatch is
   * refused with a message naming the SEP-30 path and no wallet state is
   * written.
   *
   * Settings keeps `false` to preserve its existing read-only restore ("you
   * can view the wallet but not spend until you add this device's passkey"),
   * while still sharing this panel rather than copying it.
   */
  requireSignerMatch?: boolean;
  /** Called on success — the sign-in screen navigates to the dashboard here. */
  onRestored?: (result: RestorePanelResult) => void;
  testIDPrefix?: string;
};

type RestoreStatus = 'idle' | 'decrypting' | 'done';

/**
 * Shared restore-from-backup-file panel (V192 / #765).
 *
 * Exists once and is used by both Settings → Wallet backup and the sign-in
 * screen, so the two cannot drift into accepting and refusing different
 * cases. Reuses `pickBackupFile` / `readBackupFile` / `restoreFromFile`;
 * the sign-in path adds the V191 signer check before anything is persisted.
 */
export function RestoreBackupPanel({ requireSignerMatch = true, onRestored, testIDPrefix = 'restore' }: Props) {
  const [file, setFile] = useState<PickedBackupFile | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [status, setStatus] = useState<RestoreStatus>('idle');
  const [result, setResult] = useState<RestorePanelResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tampered, setTampered] = useState(false);

  const canRestore = status !== 'decrypting' && !!file && passphrase.length > 0;

  async function handlePick() {
    setError(null);
    setTampered(false);
    setResult(null);
    setStatus('idle');
    try {
      const picked = await pickBackupFile();
      if (picked) setFile(picked);
    } catch {
      setError('Could not open the file picker.');
    }
  }

  async function handleRestore() {
    if (!canRestore || !file) return;
    setError(null);
    setTampered(false);
    setStatus('decrypting');

    // PBKDF2 blocks the JS thread — let the spinner paint first.
    await new Promise((resolve) => setTimeout(resolve, 0));

    try {
      const restored: RestorePanelResult = requireSignerMatch
        ? await restoreBackupWithSignerCheck(file, passphrase)
        : await restoreFromFile(file, passphrase);
      setResult(restored);
      setStatus('done');
      setPassphrase('');
      onRestored?.(restored);
    } catch (err) {
      setStatus('idle');
      // A failed authentication tag is the one error the user must not read as
      // "try again harder" — the file is either not theirs or not intact.
      const isTamper = err instanceof BackupTamperError;
      setTampered(isTamper);
      setError(describeError(err, 'Could not restore from that file.'));
    }
  }

  const restoredAddress =
    result && 'address' in result ? result.address : result?.metadata.address ?? null;
  const restoredSigners = result?.metadata.signers.length ?? 0;

  return (
    <View style={styles.wrap}>
      <Button
        label={file ? 'Choose another file' : 'Choose the file'}
        outline
        onPress={handlePick}
        disabled={status === 'decrypting'}
        testID={`${testIDPrefix}-choose-file`}
      />
      {file ? (
        <Words as="detail" muted lines={1}>
          {file.name}
        </Words>
      ) : null}
      <Field
        label="Passphrase of the file"
        value={passphrase}
        onChange={setPassphrase}
        placeholder="The passphrase of the file"
        input={{ secureTextEntry: true, editable: status !== 'decrypting' }}
        testID={`${testIDPrefix}-passphrase`}
      />
      <Button
        label={status === 'decrypting' ? 'Opening the file' : 'Bring it back'}
        busy={status === 'decrypting'}
        disabled={!canRestore && status !== 'decrypting'}
        onPress={handleRestore}
        testID={`${testIDPrefix}-submit`}
      />
      {status === 'done' && result ? (
        <Note tone="good" testID={`${testIDPrefix}-success`}>
          {`${restoredAddress ? `${short(restoredAddress)} is back, with ${restoredSigners} ${restoredSigners === 1 ? 'passkey' : 'passkeys'}. ` : 'The wallet is back. '}${
            requireSignerMatch
              ? 'The passkey of this phone is one of them, so you are signed in.'
              : 'You can look at it here. To spend from it, add the passkey of this phone to the wallet.'
          }`}
        </Note>
      ) : null}
      {error ? (
        <Note tone="bad" testID={`${testIDPrefix}-error`}>
          {tampered ? `${error} Either the passphrase is wrong or the file was changed. Nothing on this phone has changed.` : error}
        </Note>
      ) : null}
    </View>
  );
}

function describeError(err: unknown, fallback: string): string {
  if (err instanceof BackupError || err instanceof Error) return err.message;
  return fallback;
}

const styles = StyleSheet.create({
  wrap: { gap: 12, marginTop: 14 },
});
