/**
 * The recovery file: save one, or bring a wallet back from one.
 *
 * What somebody has to know before they trust it stands first: it finds the wallet
 * again and does not spend from it, because the key never leaves the passkey.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Block, Button, Field, Head, Line, Note, Pill, Screen, Words } from '../../components/kit';
import { RestoreBackupPanel } from '../../components/RestoreBackupPanel';
import { BackupError } from '../../lib/backup';
import { exportBackupToFile, shareBackupFile, type BackupExport } from '../../lib/backupFile';

/**
 * The file ends up in places its owner does not fully control, a cloud drive or a chat,
 * so the passphrase is all that keeps it shut.
 */
const MIN_PASSPHRASE_LENGTH = 12;

type ExportStatus = 'idle' | 'encrypting' | 'done';

export default function BackupScreen() {
  const [side, setSide] = useState<'Save' | 'Bring back'>('Save');
  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [status, setStatus] = useState<ExportStatus>('idle');
  const [result, setResult] = useState<BackupExport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const tooShort = passphrase.length > 0 && passphrase.length < MIN_PASSPHRASE_LENGTH;
  const mismatched = confirmation.length > 0 && confirmation !== passphrase;
  const canExport =
    status !== 'encrypting'
    && passphrase.length >= MIN_PASSPHRASE_LENGTH
    && confirmation === passphrase;

  async function handleExport() {
    if (!canExport) return;
    setError(null);
    setNotice(null);
    setResult(null);
    setStatus('encrypting');

    // PBKDF2 runs synchronously on the JS thread. Yield once so the state change
    // above is committed and the spinner is on screen before it starts.
    await new Promise((resolve) => setTimeout(resolve, 0));

    try {
      const exported = await exportBackupToFile(passphrase);
      setResult(exported);
      setStatus('done');
      // The passphrase is not needed again, and holding it in component state
      // for the rest of the session serves no purpose.
      setPassphrase('');
      setConfirmation('');
      await offerShare(exported);
    } catch (err) {
      setStatus('idle');
      setError(describeError(err, 'The file could not be made. Try again.'));
    }
  }

  async function offerShare(exported: BackupExport) {
    try {
      const shared = await shareBackupFile(exported.uri, exported.filename);
      if (!shared) {
        setNotice('This phone cannot share the file from here.');
      }
    } catch {
      setNotice('The file is not saved yet. Press “Save the file” again.');
    }
  }

  const saving = side === 'Save';
  return (
    <Screen
      testID="backup-screen"
      keyboard
      head={<Head title="Recovery file" right={null} />}
      footOn="sand"
      foot={
        saving ? (
          <>
            {error || notice ? (
              <Note tone={error ? 'bad' : 'quiet'} style={styles.said}>
                {error ?? notice}
              </Note>
            ) : null}
            {result ? (
              <Button label="Save the file" onPress={() => void offerShare(result)} testID="backup-share" />
            ) : (
              <Button label={status === 'encrypting' ? 'Closing the file' : 'Make the file'} busy={status === 'encrypting'} disabled={!canExport && status !== 'encrypting'} onPress={handleExport} testID="backup-make" />
            )}
          </>
        ) : undefined
      }
    >
      <View style={styles.lead}>
        <Pill options={['Save', 'Bring back']} value={side} onChange={setSide} fill label="Save a file or bring one back" />
        <Words style={styles.words}>
          {saving
            ? 'It finds this wallet again on a new phone. Your passkey is not in it, so nobody can spend with the file alone.'
            : 'Choose the file and type the passphrase you closed it with.'}
        </Words>
      </View>
      <Block>
        {saving ? (
          result ? (
            <>
              <Words as="heading">The file is made</Words>
              <Words style={styles.words}>Keep it where you still reach it without this phone.</Words>
              <Line name="File" value={result.filename} />
            </>
          ) : (
            <>
              <Line first name="In it" value="Address, public keys, settings" />
              <Line name="Not in it" value="Any key that can spend" />
              <Field
                label="Passphrase"
                value={passphrase}
                onChange={setPassphrase}
                placeholder={`${MIN_PASSPHRASE_LENGTH} characters or more`}
                trouble={tooShort ? `Use ${MIN_PASSPHRASE_LENGTH} characters or more.` : null}
                input={{ secureTextEntry: true, editable: status !== 'encrypting' }}
                style={styles.field}
                testID="backup-passphrase"
              />
              <Field
                label="Passphrase again"
                value={confirmation}
                onChange={setConfirmation}
                placeholder="Type it again"
                trouble={mismatched ? 'These two are not the same.' : null}
                input={{ secureTextEntry: true, editable: status !== 'encrypting' }}
                style={styles.field}
                testID="backup-passphrase-again"
              />
              <Words as="detail" muted style={styles.field}>
                Nobody can bring a lost passphrase back. Without it the file opens nothing.
              </Words>
            </>
          )
        ) : (
          <RestoreBackupPanel requireSignerMatch={false} />
        )}
      </Block>
    </Screen>
  );
}

function describeError(err: unknown, fallback: string): string {
  return err instanceof BackupError ? err.message : fallback;
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 14 },
  words: { marginTop: 12, marginBottom: 6 },
  field: { marginTop: 14 },
  said: { marginBottom: 12 },
});
