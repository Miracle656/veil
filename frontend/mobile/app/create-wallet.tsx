import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Keypair } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';
import { useRouter } from 'expo-router';
import Constants, { ExecutionEnvironment } from 'expo-constants';

import { Block, Button, Head, Icon, Note, Press, Row, Screen, TextLink, useGround, Words, type IconName } from '../components/kit';
import { useWallet } from '../components/WalletProvider';
import { errorMessage } from '../lib/errorMessage';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import { getNetwork } from '../lib/network';
import { evaluatePrf, isExcludedCredentialExists, isNoCredentialProvider, NO_CREDENTIAL_PROVIDER_MESSAGE } from '../lib/passkey';
import { createPasskeyWallet, FEE_PAYER_PRF_SALT, recreatePasskeyWallet, type PasskeyWalletResult } from '../lib/passkeyWallet';
import { getSdkItem, SDK_KEY_ID } from '../lib/sdkStorage';
import { createTestnetWallet } from '../lib/testnetWallet';
import { hasUsableWallet } from '../lib/walletStore';

/** Passkeys need the native module, which Expo Go does not have. */
const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

type Unfinished = Extract<PasskeyWalletResult, { status: 'unsupported' }>;
type Issue = Unfinished['issue'] | 'funded';
type Step =
  | { is: 'ready' }
  /** A wallet is on this phone, on this network: a new one would take its place. */
  | { is: 'has-one' }
  /** The passkey is there, the wallet it opens is not on this phone. */
  | { is: 'has-passkey' }
  /** The passkey was made; the way back to the wallet was not. Nothing is kept yet. */
  | { is: 'no-way-back'; made: Unfinished; issue: Issue };

/** What went wrong with the way back, and what helps. Nobody is sent into the phone's settings for it. */
const NO_WAY_BACK: Record<Issue, { title: string; says: string }> = {
  unsupported: {
    title: 'It would not follow you to a new phone',
    says: 'Your password manager keeps the passkey, but not the part that finds this wallet on another phone. Use another passkey. If you go on with this one, save the key of its spending account too: a recovery file finds the wallet, but not the money in that account.',
  },
  cancelled: {
    title: 'Your phone asks twice',
    says: 'The second question was closed. Without it this wallet cannot be opened on a new phone. Try again and answer it.',
  },
  failed: {
    title: 'One part is missing',
    says: 'The way back to this wallet could not be set up, so a new phone would not find it. Try again before you put money in.',
  },
  funded: {
    title: 'Keep this passkey',
    says: 'The spending account of this wallet is on the ledger already, and another passkey would leave behind what it holds. Save a recovery file, so this wallet can be found from another phone, and the key of its spending account, which is not in that file.',
  },
};

/**
 * "Your passkey": what it is, and the button that makes it, and with it the wallet. A
 * wallet that is already on this phone is never replaced from here.
 */
export default function CreateWallet() {
  const router = useRouter();
  const { wallet } = useWallet();
  const [step, setStep] = useState<Step>({ is: 'ready' });
  const [busy, setBusy] = useState<null | 'passkey' | 'key' | 'again' | 'go-on'>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    void hasUsableWallet()
      .catch(() => false)
      .then((has) => {
        if (has && !gone) setStep((now) => (now.is === 'ready' ? { is: 'has-one' } : now));
      });
    return () => {
      gone = true;
    };
  }, []);

  const home = (then?: '/settings/backup') => {
    // Nothing of the way here is left behind Home.
    if (router.canDismiss?.()) router.dismissAll();
    router.replace('/dashboard');
    if (then) router.push(then);
  };

  const run = async (what: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try {
      await work();
    } catch (e) {
      // The passkey is on the phone and only this app forgot it: signing in is the answer.
      if (isExcludedCredentialExists(e)) setStep({ is: 'has-passkey' });
      // Android's own words read like a fault of this app. Its phone has no place for passkeys.
      else if (isNoCredentialProvider(e)) setError(NO_CREDENTIAL_PROVIDER_MESSAGE);
      // Who closed the question themselves knows it: no comment.
      else if (!isPasskeyCancellation(e)) setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  /** Looked up again at the button: the answer may have changed since the screen opened. */
  const mayMake = async () => {
    // When the phone cannot say, none is made: it could stand in the place of one that is there.
    if (!(await hasUsableWallet())) return true;
    setStep({ is: 'has-one' });
    return false;
  };
  const took = (result: PasskeyWalletResult) => {
    if (result.status === 'created') home();
    else setStep({ is: 'no-way-back', made: result, issue: result.issue });
  };

  const makePasskey = () =>
    run('passkey', async () => {
      if (!(await mayMake())) return;
      // An id that is already stored means a passkey was made here and its run did not
      // finish. A second one is refused by the phone, every time; signing in works.
      if (await getSdkItem(SDK_KEY_ID)) {
        setStep({ is: 'has-passkey' });
        return;
      }
      took(await createPasskeyWallet(wallet));
    });
  /** Without a passkey, on the test network only, where the test money for it is given away. */
  const makeKey = () =>
    run('key', async () => {
      if (!(await mayMake())) return;
      await createTestnetWallet();
      home();
    });
  const anotherPasskey = () =>
    run('again', async () => {
      const again = await recreatePasskeyWallet(wallet);
      if (again.ok) took(again.result);
      else setStep((now) => (now.is === 'no-way-back' ? { ...now, issue: 'funded' } : now));
    });
  const askAgain = (made: Unfinished) =>
    run('again', async () => {
      if (!made.keyId) return;
      const answer = await evaluatePrf(made.keyId, FEE_PAYER_PRF_SALT);
      if (answer.outcome === 'ok' && answer.output) {
        await made.commit(Keypair.fromRawEd25519Seed(Buffer.from(answer.output.subarray(0, 32))));
        home();
        return;
      }
      setStep({ is: 'no-way-back', made, issue: answer.outcome === 'ok' ? 'unsupported' : answer.outcome });
    });
  const goOn = (made: Unfinished, then?: '/settings/backup') =>
    run('go-on', async () => {
      await made.commit();
      home(then);
    });

  const said = error ? (
    <Note tone="bad" style={styles.said} testID="create-wallet-error">
      {error}
    </Note>
  ) : null;

  if (step.is === 'has-one') {
    return (
      <Screen
        testID="create-wallet-has-one-screen"
        head={<Head title="Your passkey" right={null} />}
        footOn="sand"
        foot={<Button label="Open my wallet" onPress={() => home()} testID="create-wallet-open-mine" />}
      >
        <Block>
          <Words as="heading">You already have a wallet</Words>
          <Words style={styles.body}>
            It is on this phone. A new one would take its place, so Veil does not make one here. If you want to start over, remove this wallet first: that page says what you need to get back to it.
          </Words>
          <TextLink label="Remove this wallet" onPress={() => router.push('/settings/danger')} testID="create-wallet-remove" />
        </Block>
      </Screen>
    );
  }

  if (step.is === 'has-passkey') {
    return (
      <Screen
        testID="create-wallet-already-registered-screen"
        head={<Head title="Your passkey" right={null} onBack={() => setStep({ is: 'ready' })} />}
        footOn="sand"
        foot={<Button label="Sign in with my passkey" onPress={() => router.replace('/login')} testID="create-wallet-sign-in-instead" />}
      >
        <Block>
          <Words as="heading">This phone has your passkey</Words>
          <Words style={styles.body}>It is the key to a wallet you made before. Sign in with it, and everything is where you left it.</Words>
        </Block>
      </Screen>
    );
  }

  if (step.is === 'no-way-back') {
    const { made, issue } = step;
    const { title, says } = NO_WAY_BACK[issue];
    const file = () => goOn(made, '/settings/backup');
    return (
      <Screen
        testID="create-wallet-prf-warning-screen"
        head={<Head title="Your passkey" right={null} onBack={() => setStep({ is: 'ready' })} />}
        footOn="sand"
        foot={
          <>
            {said}
            {issue === 'funded' ? (
              <Button label="Save a recovery file" busy={busy === 'go-on'} onPress={file} testID="create-wallet-save-backup-precommit" />
            ) : issue === 'unsupported' ? (
              <Button label="Use another passkey" busy={busy === 'again'} disabled={busy === 'go-on'} onPress={anotherPasskey} testID="create-wallet-recreate-precommit" />
            ) : (
              <Button label="Try again" busy={busy === 'again'} disabled={busy === 'go-on'} onPress={() => askAgain(made)} testID="create-wallet-retry-recovery-precommit" />
            )}
            {issue === 'funded' ? null : (
              <Button label="Save a recovery file" outline style={styles.second} disabled={busy !== null} onPress={file} testID="create-wallet-save-backup-precommit" />
            )}
          </>
        }
      >
        <Block>
          <Words as="heading">{title}</Words>
          <Words style={styles.body}>{says}</Words>
          <TextLink label="Go on with this passkey" onPress={() => goOn(made)} testID="create-wallet-continue-unsupported" />
        </Block>
      </Screen>
    );
  }

  const testNetwork = !!getNetwork().friendbotUrl;
  return (
    <Screen
      testID="create-wallet-screen"
      head={<Head title="Your passkey" right={null} />}
      footOn="sand"
      foot={
        <>
          {said}
          {IN_EXPO_GO ? (
            <Button label="Make a test wallet" busy={busy === 'key'} onPress={makeKey} testID="create-wallet-button" />
          ) : (
            <Button label={busy === 'passkey' ? 'Your phone is making it' : 'Make my passkey'} busy={busy === 'passkey'} disabled={busy === 'key'} onPress={makePasskey} testID="create-passkey-button" />
          )}
        </>
      }
    >
      <Words style={styles.lead}>It is the key to this wallet. Your phone makes it and keeps it safe.</Words>
      <Block>
        <Words as="heading" style={styles.first}>
          What it does
        </Words>
        <Does icon="agent" name="Opens and signs" detail="Your face, finger or PIN proves it is you" first />
        <Does icon="phone" name="Follows you to a new phone" detail="It is saved with your Google account" />
        <Does icon="eyeOff" name="Stays private" detail="Veil never sees it, and cannot make it again" />
        <View style={styles.room} />
        {IN_EXPO_GO ? null : (
          // Said before the button, because nothing can find it out: after a new
          // installation the phone makes a second passkey without a word, and the
          // money stays in the first wallet.
          <Used onPress={() => router.replace('/login')} />
        )}
        {testNetwork && !IN_EXPO_GO ? (
          <TextLink label={busy === 'key' ? 'Making a test wallet' : 'Try it without a passkey'} onPress={makeKey} style={styles.middle} testID="create-wallet-button" />
        ) : null}
      </Block>
    </Screen>
  );
}

const Does = ({ icon, name, detail, first }: { icon: IconName; name: string; detail: string; first?: boolean }) => (
  <Row name={name} detail={detail} left={<Icon name={icon} size={26} />} first={first} high={76} />
);

function Used({ onPress }: { onPress: () => void }) {
  const { outline } = useGround();
  return (
    <View testID="create-wallet-new-wallet-notice">
      <Press
        onPress={onPress}
        label="Used Veil before? Sign in instead. A new passkey makes a new, empty wallet."
        style={[styles.used, { borderColor: outline }]}
        testID="create-wallet-sign-in-link"
      >
        <View style={styles.usedWords}>
          <Words as="label">Used Veil before?</Words>
          <Words as="detail">Sign in instead. A new passkey makes a new, empty wallet.</Words>
        </View>
        <Icon name="go" size={20} weight={2} />
      </Press>
    </View>
  );
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 14 },
  first: { marginBottom: 6 },
  body: { marginTop: 10, marginBottom: 8 },
  room: { flexGrow: 1, minHeight: 12 },
  used: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1.5, borderRadius: 20, paddingVertical: 13, paddingLeft: 18, paddingRight: 14 },
  usedWords: { flex: 1, gap: 2 },
  middle: { alignSelf: 'center' },
  second: { marginTop: 10 },
  said: { marginBottom: 12 },
});
