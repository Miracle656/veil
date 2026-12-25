import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Constants, { ExecutionEnvironment } from 'expo-constants';

import { Block, Button, Field, Head, Note, Row, Screen, Sheet, Words } from '../components/kit';
import { RestoreBackupPanel } from '../components/RestoreBackupPanel';
import { errorMessage } from '../lib/errorMessage';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import { loginWithAddress, loginWithPasskey } from '../lib/passkeyLogin';
// TODO(#1003): remove platform limitation warning when multi-origin wallets are live
import { SIGN_IN_LIMITATION_MESSAGE } from '../lib/platformLimitation';
import { importTestnetWallet } from '../lib/testnetWallet';
import { hasUsableWallet } from '../lib/walletStore';

const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/** A wallet is here already. Bringing in a bare key would take its place. */
const HAS_ONE = 'There is a wallet on this phone already, and this key would take its place. Remove that wallet first, in Settings.';

/**
 * "I already have one". The phone shows its passkeys, one of them opens the wallet, also
 * on a new phone, as long as the passkey itself came along with the Google account.
 * Without that there are three more ways: the wallet's address (its passkeys are public
 * on the ledger, so any of them proves itself), a recovery file, and recovery servers. A
 * wallet that is a bare key is brought in by that key.
 */
export default function LoginScreen() {
  const router = useRouter();
  const { ask } = useLocalSearchParams<{ ask?: string }>();
  const [busy, setBusy] = useState<null | 'passkey' | 'address' | 'key'>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | 'address' | 'file' | 'key'>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [key, setKey] = useState('');

  const home = () => {
    setSheet(null);
    if (router.canDismiss?.()) router.dismissAll();
    router.replace('/dashboard');
  };
  const run = async (what: NonNullable<typeof busy>, work: () => Promise<unknown>, say: (words: string) => void) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    setTrouble(null);
    try {
      await work();
      home();
    } catch (e) {
      // Who closed the question themselves knows it: no comment.
      if (!isPasskeyCancellation(e)) say(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const withPasskey = () => run('passkey', loginWithPasskey, setError);
  const withAddress = () => run('address', () => loginWithAddress(address), setTrouble);
  const withKey = () =>
    run(
      'key',
      async () => {
        if (await hasUsableWallet()) throw new Error(HAS_ONE);
        await importTestnetWallet(key).catch((e: unknown) => {
          throw /seed|checksum|encoded|version|invalid/i.test(String(e)) ? new Error('This is not a secret key. It starts with S and has 56 characters.') : e;
        });
        setKey('');
      },
      setTrouble,
    );
  const open = (which: NonNullable<typeof sheet>) => {
    setTrouble(null);
    setError(null);
    setSheet(which);
  };
  const shut = () => {
    setSheet(null);
    setTrouble(null);
    // A key is not kept on the screen when it is put away.
    setKey('');
  };

  // From the first screen the phone's passkeys come up at once, as they were asked for.
  const asked = useRef(false);
  const first = useRef(withPasskey);
  useEffect(() => {
    if (ask !== '1' || asked.current || IN_EXPO_GO) return;
    asked.current = true;
    const soon = setTimeout(() => void first.current(), 360);
    return () => clearTimeout(soon);
  }, [ask]);

  return (
    <Screen
      testID="login-screen"
      head={<Head title="Sign in" right={null} />}
      footOn="sand"
      foot={
        <>
          {error ? (
            <Note tone="bad" style={styles.said} testID="login-error">
              {error}
            </Note>
          ) : null}
          {IN_EXPO_GO ? null : (
            <Button label={busy === 'passkey' ? 'Waiting for your passkey' : 'Sign in with my passkey'} busy={busy === 'passkey'} onPress={withPasskey} testID="login-passkey-button" />
          )}
        </>
      }
    >
      <Words style={styles.lead}>Your passkey opens your wallet, also on a new phone. It comes along with your Google account.</Words>
      <Block>
        <Words as="heading" style={styles.first}>
          Without the passkey
        </Words>
        <Row name="I know the address" detail="Then any passkey of that wallet will do" onPress={() => open('address')} first testID="login-address-toggle" />
        <Row name="I have a recovery file" detail="And the passphrase it was closed with" onPress={() => open('file')} testID="login-restore-toggle" />
        <Row name="I set up recovery servers" detail="They let a new passkey in" onPress={() => router.push('/recover')} testID="login-recover" />
        <Row name="I have a secret key" detail="For a wallet without a passkey" onPress={() => open('key')} testID="login-secret-toggle" />
        <View style={styles.room} />
        <View testID="platform-limitation-notice">
          <Words as="detail" muted>
            {SIGN_IN_LIMITATION_MESSAGE}
          </Words>
        </View>
      </Block>

      <Sheet visible={sheet === 'address'} onClose={shut} held={busy === 'address'} title="The address of your wallet">
        <Field
          label="Address of your wallet"
          value={address}
          onChange={(next) => setAddress(next.trim())}
          placeholder="It starts with C"
          mono
          trouble={trouble}
          input={{ autoCapitalize: 'characters', autoComplete: 'off', editable: busy === null, onSubmitEditing: () => void withAddress() }}
          style={styles.field}
          testID="login-address-input"
        />
        <Button label="Sign in" busy={busy === 'address'} disabled={address.length === 0} onPress={withAddress} testID="login-address-submit" />
      </Sheet>

      <Sheet visible={sheet === 'file'} onClose={shut} title="Your recovery file">
        <View testID="login-restore-panel">
          <RestoreBackupPanel requireSignerMatch testIDPrefix="login-restore" onRestored={home} />
        </View>
      </Sheet>

      <Sheet visible={sheet === 'key'} onClose={shut} held={busy === 'key'} title="Your secret key">
        <Words as="detail" muted style={styles.warn}>
          Whoever has this key has the wallet. Type it here and nowhere else.
        </Words>
        <Field
          label="Secret key"
          value={key}
          onChange={(next) => setKey(next.trim())}
          placeholder="It starts with S"
          mono
          trouble={trouble}
          input={{ autoCapitalize: 'characters', autoComplete: 'off', secureTextEntry: true, editable: busy === null }}
          style={styles.field}
          testID="login-secret-input"
        />
        <Button label="Bring it in" busy={busy === 'key'} disabled={key.length < 56} onPress={withKey} testID="login-secret-submit" />
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 14 },
  first: { marginBottom: 4 },
  room: { flexGrow: 1, minHeight: 16 },
  said: { marginBottom: 12 },
  field: { marginVertical: 16 },
  warn: { marginTop: 6 },
});
