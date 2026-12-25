/**
 * Danger zone — the mobile counterpart of the web wallet's
 * `app/settings/danger/page.tsx`.
 *
 * The web page is the home of a wallet's irreversible actions; on mobile the one
 * that matters is Reset wallet. Everything about this screen is shaped by that:
 *
 *   • It is reachable on BOTH networks. The old reset lived in the testnet-only
 *     Developer group, so a mainnet user (real funds) had no supported way to
 *     start over.
 *   • The reset cannot happen from a single tap. The user must type the word and
 *     tick the acknowledgement before the button unlocks.
 *   • Before the destructive control is even enabled, the screen offers a backup
 *     and states plainly what is lost and what survives.
 *
 * It does NOT sign anything. Reset only deletes local state, so the signing
 * ceremony in lib/walletConnect.ts is untouched.
 */

import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { Block, Button, Field, Head, Icon, Line, Note, Press, Screen, short, useGround, Words } from '../../components/kit';
import { useWallet } from '../../components/WalletProvider';
import { useNetwork } from '../../hooks/useNetwork';
import { waysBack } from '../../lib/settingsFacts';
import { getWalletAddress, resetWallet } from '../../lib/walletStore';
import { otherNetwork, toTheWalletThereIs, walletOn } from '../../lib/whichWallet';

/** The word that has to be typed before the button works. */
export const CONFIRM_WORD = 'REMOVE';

/**
 * "Remove this wallet": what goes, what stays, what it takes to come back, and then a
 * word to type. It takes the wallet of the money that is on now, and no other.
 */
export default function RemoveWalletScreen() {
  const router = useRouter();
  const { clearSession } = useWallet();
  const { networkName } = useNetwork();
  const real = networkName === 'mainnet';
  const [address, setAddress] = useState<string | null>(null);
  const [ways, setWays] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const [typed, setTyped] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    void getWalletAddress().then((value) => !gone && setAddress(value), () => undefined);
    return () => {
      gone = true;
    };
  }, []);
  // Only a wallet that is there can stay. Where the phone cannot say, nothing is promised.
  useEffect(() => {
    let gone = false;
    void walletOn(otherNetwork(networkName)).then((there) => !gone && setOther(there), () => undefined);
    return () => {
      gone = true;
    };
  }, [networkName]);
  // Somebody who has just saved a recovery file comes back to see it counted.
  useFocusEffect(
    useCallback(() => {
      let gone = false;
      void waysBack().then((n) => !gone && setWays(n));
      return () => {
        gone = true;
      };
    }, []),
  );

  const ready = typed.trim().toUpperCase() === CONFIRM_WORD && understood;
  const remove = async () => {
    if (!ready || removing) return;
    setRemoving(true);
    setError(null);
    try {
      // Both, in this order: the signer in memory, then all that is stored.
      clearSession();
      await resetWallet();
      if (router.canDismiss?.()) router.dismissAll();
      // The wallet of the other money, when there is one, is still here and still theirs.
      router.replace((await toTheWalletThereIs().catch(() => 'none')) === 'none' ? '/welcome' : '/dashboard');
    } catch {
      setRemoving(false);
      setError('It could not be removed completely. Nothing was sent. Try again.');
    }
  };

  return (
    <Screen
      testID="danger-screen"
      keyboard
      head={<Head title="Remove this wallet" right={null} />}
      footOn="sand"
      foot={
        <>
          {error ? (
            <Note tone="bad" style={styles.said}>
              {error}
            </Note>
          ) : null}
          <Button label={removing ? 'Removing it' : ready ? 'Remove it from this phone' : `Type ${CONFIRM_WORD} first`} busy={removing} disabled={!ready} onPress={remove} testID="danger-remove" />
        </>
      }
    >
      <Words style={styles.lead}>
        {real ? 'This is your wallet with real money.' : 'This is your wallet with test money.'} The money stays on the ledger. This phone forgets how to reach it.
      </Words>
      <Block>
        {address ? <Line first name="Wallet" value={short(address)} mono /> : null}
        <Line first={!address} name="Goes" value="Its key, its history, its deposit addresses" />
        {other ? <Line name="Stays" value={`The other wallet, for ${real ? 'test' : 'real'} money`} /> : null}
        <Line name="Ways back in" value={ways ?? 'Look'} onPress={() => router.push('/settings/recovery')} testID="danger-ways" />
        <Words style={styles.warn}>
          Without a way back nobody can open it again, and Veil cannot either. {ways === 'Its key is only here' ? 'The key of its spending account is only on this phone, and a recovery file does not hold it. Save that key first' : 'Save a recovery file first'}, or send what is in it to another wallet.
        </Words>
        <Understood on={understood} onPress={() => setUnderstood((now) => !now)} />
        <Field label={`Type ${CONFIRM_WORD}`} value={typed} onChange={setTyped} placeholder={CONFIRM_WORD} input={{ autoCapitalize: 'characters', editable: !removing }} testID="danger-word" />
      </Block>
    </Screen>
  );
}

function Understood({ on, onPress }: { on: boolean; onPress: () => void }) {
  const { text, outline, bg } = useGround();
  return (
    <Press role="checkbox" label="I have a way back, or I do not need this wallet any more" state={{ checked: on }} haptic onPress={onPress} style={styles.check} testID="danger-understood">
      <View style={[styles.box, { borderColor: on ? text : outline }, on && { backgroundColor: text }]}>{on ? <Icon name="check" size={20} weight={2.6} color={bg} /> : null}</View>
      <Words style={styles.grow}>I have a way back, or I do not need this wallet any more.</Words>
    </Press>
  );
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 14 },
  warn: { marginTop: 14, marginBottom: 6 },
  said: { marginBottom: 12 },
  grow: { flex: 1 },
  check: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, marginBottom: 8 },
  box: { width: 28, height: 28, borderRadius: 9, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
