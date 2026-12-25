/**
 * Link Discord — prove this wallet is yours and get your roles in the Veil
 * Discord server.
 *
 * Reached two ways: the link the bot gives (`…/link-discord?code=…`, which
 * arrives with the code filled in) and Settings → Link Discord (where the code
 * is typed).
 *
 * The screen never signs straight away. It first asks the backend whose code
 * this is and shows that Discord name, because the one thing a stranger could
 * try is handing someone their own code: "tap this to get your roles" would
 * then put the victim's roles on the stranger's account. Seeing the wrong name
 * is the user's chance to stop.
 *
 * Nothing here sends a transaction or spends anything; the copy says so, since
 * a fingerprint prompt in a wallet otherwise reads as a payment.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { Block, Button, Field, Head, Line, Note, Reading, Screen, short, TextLink, Words } from '../components/kit';
import {
  canLinkOnThisNetwork,
  getLinkableAccounts,
  linkDiscord,
  lookUpLinkCode,
  normalizeLinkCode,
  type LinkableAccounts,
  type LinkCodeInfo,
  type LinkResult,
} from '../lib/discordLink';
import { errorMessage } from '../lib/errorMessage';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';

export default function LinkDiscordScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ code?: string }>();

  const [accounts, setAccounts] = useState<LinkableAccounts | undefined>(undefined);
  const [typed, setTyped] = useState('');
  const [info, setInfo] = useState<LinkCodeInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LinkResult | null>(null);

  useEffect(() => {
    let alive = true;
    getLinkableAccounts()
      .then((found) => alive && setAccounts(found))
      .catch(() => alive && setAccounts({ wallet: null, spending: null }));
    return () => {
      alive = false;
    };
  }, []);

  const lookUp = useCallback(async (raw: string) => {
    const code = normalizeLinkCode(raw);
    if (!code) {
      setError('This is not a code of the Veil bot. It has eight letters and digits.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setInfo(await lookUpLinkCode(code));
    } catch (caught) {
      setError(errorMessage(caught) || 'The code could not be checked. Try again.');
    } finally {
      setBusy(false);
    }
  }, []);

  // A code that came with the link is looked up at once; the user still has
  // to read the name and approve.
  const linkedCode = typeof params.code === 'string' ? params.code : '';
  useEffect(() => {
    if (!linkedCode) return;
    setTyped(linkedCode);
    void lookUp(linkedCode);
  }, [linkedCode, lookUp]);

  const approve = useCallback(async () => {
    if (!info || !accounts) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await linkDiscord(info, accounts));
    } catch (caught) {
      if (isPasskeyCancellation(caught)) {
        setError('You closed the question. Nothing was linked.');
      } else {
        setError(errorMessage(caught) || 'It could not be linked. Nothing has changed.');
      }
    } finally {
      setBusy(false);
    }
  }, [accounts, info]);

  const hasWallet = Boolean(accounts?.wallet || accounts?.spending);
  const onMainnet = canLinkOnThisNetwork();

  const done = () => (router.canGoBack() ? router.back() : router.replace('/dashboard'));

  let body: ReactNode;
  let button: { label: string; onPress: () => void; disabled?: boolean } | null = null;
  if (accounts === undefined) {
    body = <Reading />;
  } else if (!hasWallet) {
    button = { label: 'Make a wallet', onPress: () => router.replace('/create-wallet') };
    body = (
      <>
        <Words as="heading">No wallet on this phone yet</Words>
        <Words style={styles.words}>Make one or sign in first, then come back.</Words>
      </>
    );
  } else if (!onMainnet) {
    button = { label: 'Open Settings', onPress: () => router.replace('/settings') };
    body = (
      <>
        <Words as="heading">Roles are for real money</Words>
        <Words style={styles.words}>This phone uses test money now. Change to real money at the top of Settings, then open the link from Discord again.</Words>
      </>
    );
  } else if (result) {
    button = { label: 'Done', onPress: done };
    body = (
      <>
        <Words as="heading">{`Linked to ${info?.discordUsername ?? 'your Discord account'}`}</Words>
        {!result.inServer ? (
          <Words style={styles.words}>That account is not in the Veil server yet. Join it, and your roles come with the next daily check.</Words>
        ) : result.roles.length > 0 ? (
          result.roles.map((role, i) => <Line key={role} first={i === 0} name={i === 0 ? 'Your roles' : ''} value={role} />)
        ) : (
          <Words style={styles.words}>No roles yet. They are for a Veil wallet, a Veil name, a Veil-ian, and for using your wallet.</Words>
        )}
        {result.incomplete ? <Words style={styles.words}>Some of it could not be checked just now. It is tried again.</Words> : null}
        <Words as="detail" muted style={styles.words}>
          The roles are checked every day. To undo this, use /unlink in the Veil server.
        </Words>
      </>
    );
  } else if (info) {
    button = { label: busy ? 'Waiting for you' : accounts.wallet ? 'Confirm with your passkey' : 'Confirm', onPress: () => void approve() };
    body = (
      <>
        <Words as="heading">Is this you?</Words>
        <Line first name="On Discord" value={info.discordUsername} />
        {accounts.wallet ? <Line name="Your wallet" value={short(accounts.wallet)} mono /> : null}
        {accounts.spending ? <Line name="Spending account" value={short(accounts.spending)} mono /> : null}
        <Words style={styles.words}>You prove that these are yours. Nothing is sent and nothing is spent. Only Veil keeps the link, and your address is not shown on Discord.</Words>
        <TextLink
          label="Use another code"
          onPress={() => {
            setInfo(null);
            setError(null);
          }}
        />
      </>
    );
  } else {
    button = { label: busy ? 'Looking' : 'Look it up', disabled: !typed.trim(), onPress: () => void lookUp(typed) };
    body = (
      <>
        <Words as="heading">The code from Discord</Words>
        <Words style={styles.words}>In the Veil server, press “Verify wallet”. The bot gives you a code.</Words>
        <Field
          label="Code from the Veil bot"
          value={typed}
          onChange={(value) => {
            setTyped(value);
            setError(null);
          }}
          placeholder="ABCD-2345"
          mono
          input={{ autoCapitalize: 'characters', maxLength: 12, returnKeyType: 'go', onSubmitEditing: () => void lookUp(typed) }}
          style={styles.words}
          testID="discord-code"
        />
        <Words as="detail" muted style={styles.words}>
          Veil never writes to you first, and never asks for a key, a recovery code or a payment.
        </Words>
      </>
    );
  }

  return (
    <Screen
      testID="link-discord-screen"
      keyboard
      head={<Head title="Our Discord" right={null} />}
      footOn="sand"
      foot={
        button ? (
          <>
            {error ? (
              <Note tone="bad" style={styles.said}>
                {error}
              </Note>
            ) : null}
            <Button label={button.label} busy={busy} disabled={button.disabled} onPress={button.onPress} testID="discord-next" />
          </>
        ) : undefined
      }
    >
      <Block>
        <View>{body}</View>
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({ words: { marginTop: 12 }, said: { marginBottom: 12 } });
