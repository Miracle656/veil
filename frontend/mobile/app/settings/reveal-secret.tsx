/**
 * Reveal the secret key of a classic keypair wallet (#1041).
 *
 * For a phone that cannot make a passkey, the keypair wallet is the only
 * wallet available — and until now its secret could never leave the device.
 * The encrypted backup deliberately refuses private keys (that is correct for
 * a file destined for a cloud drive), so the keychain copy was the only copy,
 * and an uninstall destroyed the wallet silently. This screen gives the user a
 * way to take that copy off the phone, deliberately.
 *
 * The order of the screen is the design: identify the wallet → state the
 * consequences → force an acknowledgement → pass the device lock → show the
 * key. Nothing about the secret is rendered before the last step, and the key
 * is masked again as soon as the app is backgrounded or the screen loses
 * focus, so the next reveal has to go through the lock once more.
 *
 * The decision itself — whether this wallet HAS a secret that may be shown —
 * lives in `lib/secretExport.ts`, not here. A screen is a bad place for a
 * money-safety check: it is easy to render past it, and hard to test.
 */

import { useCallback, useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';

import { Block, Button, Head, Icon, Note, Press, Reading, Screen, useGround, Words } from '../../components/kit';
import { errorMessage } from '../../lib/errorMessage';
import {
  REFUSAL_COPY,
  requireDeviceUnlock,
  resolveSecretExport,
  type SecretExportState,
} from '../../lib/secretExport';
import {
  SPENDING_REFUSAL_COPY,
  resolveSpendingKeyExport,
  type SpendingKeyExportState,
} from '../../lib/spendingKeyExport';

/** The states that may be shown but never show a key. */
type Refusal =
  | Exclude<SecretExportState, { status: 'revealable' }>['status']
  | Exclude<SpendingKeyExportState, { status: 'revealable' }>['status'];

/** Every refusal's wording. The two modules share `no-wallet` and `no-secret`. */
const ALL_REFUSAL_COPY: Record<Refusal, { title: string; body: string }> = {
  ...SPENDING_REFUSAL_COPY,
  ...REFUSAL_COPY,
};

/**
 * Where the screen is. `gate` is a keypair wallet waiting for the lock;
 * `revealed` is the only phase that holds a secret, and it is dropped as soon
 * as the app is backgrounded or the screen loses focus.
 */
type Phase =
  | { name: 'loading' }
  | { name: 'gate'; address: string }
  | { name: 'refusal'; reason: Refusal; address: string | null }
  | { name: 'revealed'; address: string; secret: string };

/** The prompt the device answers. Names what is behind it, not just "unlock". */
const UNLOCK_PROMPT = 'Unlock to show the key';

export default function RevealSecretScreen() {
  const router = useRouter();

  // `?subject=spending` shows the key of a smart wallet's random spending
  // account (lib/spendingKeyExport.ts). Anything else is the keypair wallet
  // this screen was written for. The two never mix: each has its own resolver
  // and its own rules for when a key may be shown.
  const { subject } = useLocalSearchParams<{ subject?: string }>();
  const spending = subject === 'spending';
  const resolve = useCallback(
    (): Promise<SecretExportState | SpendingKeyExportState> =>
      spending ? resolveSpendingKeyExport() : resolveSecretExport(),
    [spending],
  );
  const whose = spending ? 'Your spending account' : 'Your wallet';

  const [phase, setPhase] = useState<Phase>({ name: 'loading' });
  const [acknowledged, setAcknowledged] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * Read the wallet into a phase, keeping no key.
   *
   * `resolveSecretExport` returns the secret in the `revealable` state; it is
   * dropped here on purpose. The address alone decides what to render, and
   * until the user has passed the lock there is no reason for a key to sit in
   * component state where a stray render could reach it.
   */
  const inspect = useCallback(async () => {
    const state = await resolve();
    if (state.status === 'revealable') {
      setPhase({ name: 'gate', address: state.address });
      return;
    }
    setPhase({
      name: 'refusal',
      reason: state.status,
      address: 'address' in state ? state.address : null,
    });
  }, [resolve]);

  useEffect(() => {
    void inspect().catch((err) => setError(errorMessage(err)));
  }, [inspect]);

  // Masking is not a courtesy — it is what makes the reveal one-time. Leaving
  // the screen or backgrounding the app destroys the displayed key, so showing
  // it again has to pass the device lock again.
  const conceal = useCallback(() => {
    setPhase((current) =>
      current.name === 'revealed' ? { name: 'gate', address: current.address } : current,
    );
    setAcknowledged(false);
  }, []);

  useFocusEffect(useCallback(() => conceal, [conceal]));

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') conceal();
    });
    return () => subscription.remove();
  }, [conceal]);

  /** Consequences → acknowledgement → device lock → the key. */
  async function handleReveal() {
    if (!acknowledged || busy || phase.name !== 'gate') return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const outcome = await requireDeviceUnlock({ promptMessage: UNLOCK_PROMPT });
      if (outcome !== 'unlocked') {
        if (outcome === 'cancelled') setNotice('Nothing was shown.');
        else if (outcome === 'not-protected') {
          setNotice(
            'This phone has no lock, so whoever holds it could see the key. Set a PIN in your phone’s settings first.',
          );
        } else setError('That did not work. Nothing was shown.');
        return;
      }

      // Re-read after the lock, never before it: the wallet that exists when
      // the key is shown is the one that gets shown.
      const fresh = await resolve();
      if (fresh.status === 'revealable') {
        setPhase({ name: 'revealed', address: fresh.address, secret: fresh.secret });
        return;
      }
      setNotice('The wallet changed in the meantime. Nothing was shown.');
      setPhase(
        fresh.status === 'no-wallet'
          ? { name: 'refusal', reason: 'no-wallet', address: null }
          : { name: 'refusal', reason: fresh.status, address: fresh.address },
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy(secret: string) {
    try {
      await Clipboard.setStringAsync(secret);
      setNotice(
        'It is copied. Other apps can read what is copied, and Veil cannot take it back. Paste it where only you can open it, then copy something else.',
      );
    } catch {
      setNotice('It could not be copied. Write it down.');
    }
  }

  const head = <Head title="Secret key" right={null} />;

  if (phase.name === 'loading') {
    return (
      <Screen testID="reveal-secret-screen" head={head}>
        {error ? <Note tone="bad">{error}</Note> : <Reading />}
      </Screen>
    );
  }

  // A wallet without a key to show is told why, and where to go instead.
  if (phase.name === 'refusal') {
    const refusal = ALL_REFUSAL_COPY[phase.reason];
    return (
      <Screen
        testID="reveal-secret-screen"
        head={head}
        footOn="sand"
        foot={phase.reason === 'smart-wallet' ? <Button label="Save a recovery file" onPress={() => router.push('/settings/backup')} testID="secret-refusal-backup-link" /> : undefined}
      >
        <Block>
          <View testID="secret-export-refusal">
            <Words as="heading">{refusal.title}</Words>
            <Words style={styles.body}>{refusal.body}</Words>
            {phase.address ? <Key label="Address">{phase.address}</Key> : null}
          </View>
        </Block>
      </Screen>
    );
  }

  if (phase.name === 'gate') {
    return (
      <Screen
        testID="reveal-secret-screen"
        head={head}
        footOn="sand"
        foot={
          <>
            {error || notice ? (
              <Note tone={error ? 'bad' : 'quiet'} style={styles.said}>
                {error ?? notice}
              </Note>
            ) : null}
            <Button label={busy ? 'Waiting for you' : 'Unlock and show it'} busy={busy} disabled={!acknowledged} onPress={() => void handleReveal()} testID="secret-reveal-button" />
          </>
        }
      >
        <View style={styles.lead}>
          <Words as="label">{whose}</Words>
          <Key testID="gate-address" label={whose}>
            {phase.address}
          </Key>
          <Words muted>
            {spending
              ? 'You are paid here and spend from here. Your passkey could not make its key, so the key is only on this phone. It does not open the wallet behind your passkey.'
              : 'This wallet is one account with one key, and the key is on this phone.'}
          </Words>
        </View>
        <Block>
          <View testID="secret-export-consequences">
            <Words as="heading">Before you look</Words>
            <Words style={styles.body}>Anyone who has this secret can take everything in this account, from any phone, without asking you.</Words>
            <Words style={styles.body}>This is the only copy. If the phone or the app goes, it goes too, and Veil cannot recover it.</Words>
            <Words style={styles.body}>No picture of it, no chat, no website. Write it on paper, or copy it into something only you can open.</Words>
            <Seen on={acknowledged} onPress={() => setAcknowledged((now) => !now)} />
          </View>
        </Block>
      </Screen>
    );
  }

  return (
    <Screen
      testID="reveal-secret-screen"
      head={head}
      footOn="sand"
      foot={
        <>
          {notice ? <Note style={styles.said}>{notice}</Note> : null}
          <Button label="Copy it" icon="copy" onPress={() => void handleCopy(phase.secret)} testID="secret-copy-button" />
          <Button label="Hide it" outline onPress={conceal} style={styles.second} testID="secret-hide-button" />
        </>
      }
    >
      <View style={styles.lead}>
        <View testID="secret-only-copy-banner">
          <Words>This is the only copy. It hides again when you leave this page.</Words>
        </View>
        <Words as="label" style={styles.whose}>
          {whose}
        </Words>
        <Key testID="secret-revealed-address" label={whose}>
          {phase.address}
        </Key>
      </View>
      <Block>
        <Words as="heading">Its secret key</Words>
        <Key testID="secret-revealed-value" label="Secret key. Whoever has it can spend.">
          {phase.secret}
        </Key>
      </Block>
    </Screen>
  );
}

/** A whole address or key in one piece, so that it can be marked and compared. */
const Key = ({ children, label, testID }: { children: string; label: string; testID?: string }) => (
  <Words as="address" selectable label={`${label} ${children}`} style={styles.key} testID={testID}>
    {children}
  </Words>
);

function Seen({ on, onPress }: { on: boolean; onPress: () => void }) {
  const { text, outline, bg } = useGround();
  return (
    <Press role="checkbox" label="I understand. Whoever has it can spend, and there is no other copy." state={{ checked: on }} haptic onPress={onPress} style={styles.check} testID="secret-reveal-ack">
      <View style={[styles.box, { borderColor: on ? text : outline }, on && { backgroundColor: text }]}>{on ? <Icon name="check" size={20} weight={2.6} color={bg} /> : null}</View>
      <Words style={styles.grow}>I understand. Whoever has it can spend, and there is no other copy.</Words>
    </Press>
  );
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 14 },
  body: { marginTop: 10 },
  said: { marginBottom: 12 },
  whose: { marginTop: 14 },
  key: { marginVertical: 8 },
  second: { marginTop: 10 },
  grow: { flex: 1 },
  check: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, marginTop: 10 },
  box: { width: 28, height: 28, borderRadius: 9, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
