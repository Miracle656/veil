/**
 * Fee-payer settings — the mobile port of the web wallet's
 * `app/settings/fee-payer/page.tsx` (#829).
 *
 * The smart wallet holds the funds, but a separate classic account — the fee
 * payer — signs and pays the network fee for every transaction. Until now it
 * was invisible on mobile until a transaction failed for want of gas, which is
 * exactly where a wallet recovered onto a new device starts. This screen shows
 * its address, balance and derivation, with a copy action and a QR so funding
 * it does not mean retyping 56 characters.
 *
 * The QR and the copy action are fed only by `info.address`, the fee-payer —
 * never the smart wallet's C… address, which cannot pay fees.
 *
 * The passkey check is offered for every passkey wallet, not only one whose
 * derivation was never recorded. The label is a stored record, written by
 * whichever code path last set the key; "Passkey (PRF)" therefore means
 * someone asserted it, not that anyone compared it. Only
 * `verifyFeePayerWithPasskey` compares — it evaluates the PRF, derives a key
 * and checks it against the key actually in use — so a user who wants to know
 * whether their fee payer really is reproducible from their passkey has to be
 * able to run it. Gating the button on `unknown` withheld it from exactly the
 * labels worth questioning. The check is read-only: nothing is signed and no
 * key is changed.
 */

import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';

import { Address, Button, Code, Line, Note, Reading, sayBriefly, SmallButton, TextLink, Words } from '../../components/kit';
import { Page, Text } from '../../components/settings/parts';
import { figure } from '../../services/send';
import { balanceUnits } from '../../shared/lib/yield/spending';
import { fetchFeePayerBalance, getFeePayerInfo, verifyFeePayerWithPasskey, type FeePayerBalance, type FeePayerInfo } from '../../lib/feePayerSource';

/** Where the key of this account comes from, and what that means on another phone. */
const FROM: Record<FeePayerInfo['source'], [short: string, says: string]> = {
  prf: ['Your passkey', 'Your passkey makes it again on another phone.'],
  random: ['This phone only', 'It was made on this phone, and your passkey cannot make it again. If the phone is lost, what is in this account is lost with it.'],
  'credential-id': ['Your passkey, the old way', 'It comes back with your passkey, but in a way somebody else could work out. Keep only a little here.'],
  keypair: ['Your secret key', 'This wallet is one account with one key. It is the same account.'],
  unknown: ['Not known', 'It was never written down where this key comes from. Your passkey can say.'],
};

export default function FeePayerSettingsScreen() {
  const router = useRouter();
  const [info, setInfo] = useState<FeePayerInfo | null | undefined>(undefined);
  const [balance, setBalance] = useState<FeePayerBalance | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyNote, setVerifyNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next = await getFeePayerInfo().catch(() => null);
    setInfo(next);
    if (next) setBalance(await fetchFeePayerBalance(next.address));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleCopy() {
    if (!info) return;
    await Clipboard.setStringAsync(info.address);
    sayBriefly('The address is copied.');
  }

  async function handleVerify() {
    setVerifying(true);
    setVerifyNote(null);
    try {
      const result = await verifyFeePayerWithPasskey();
      if (!result.ok) {
        setVerifyNote(
          result.reason === 'no-prf'
            ? 'Your passkey did not give the part this needs, so it could not be checked.'
            : 'There is no passkey on this phone.',
        );
      } else {
        // Confirming a label leaves the screen looking identical, so the
        // result has to be said out loud or the check reads as a no-op.
        setVerifyNote(
          result.source === 'prf'
            ? 'Checked just now: your passkey makes exactly this account.'
            : 'Checked just now: your passkey makes a different account. This one is only on this phone.',
        );
      }
      await refresh();
    } catch {
      setVerifyNote('It could not be checked. Try again.');
    } finally {
      setVerifying(false);
    }
  }

  const [from, says] = FROM[info?.source ?? 'unknown'];
  return (
    <Page title="Spending account" testID="fee-payer-screen">
      <Text>Beside the wallet itself there is this account. It pays the network’s fees and most of what you send, trade and lend. It needs a little XLM, or nothing goes out.</Text>
      {info === undefined ? <Reading /> : null}
      {info === null ? <Text muted>There is no wallet for this money on this phone.</Text> : null}
      {info ? (
        <>
          {info.source === 'random' ? (
            <View testID="fee-payer-random-warning" style={styles.gap}>
              <Note below={<TextLink label="Look at your ways back in" onPress={() => router.push('/settings/recovery')} />}>{says}</Note>
            </View>
          ) : null}
          <Line first name="In it" value={balanceLabel(balance)} testID="fee-payer-balance" />
          <Line name="Its key" value={from} testID="fee-payer-source" />
          {info.source !== 'random' ? (
            <Words as="detail" muted>
              {says}
            </Words>
          ) : null}
          {balance?.state === 'unfunded' ? <Text style={styles.gap}>It is not on the ledger yet. Send some XLM to this address first.</Text> : null}
          <Code size={200} label="QR code of your spending account" style={styles.code}>
            {info.address}
          </Code>
          <Address testID="fee-payer-address" label="Your spending account">
            {info.address}
          </Address>
          <SmallButton label="Copy address" icon="copy" outline onPress={() => void handleCopy()} style={styles.copy} testID="fee-payer-copy" />
          {info.source !== 'keypair' ? (
            <Button label={verifying ? 'Waiting for your passkey' : 'Ask my passkey'} outline busy={verifying} onPress={() => void handleVerify()} style={styles.gap} testID="fee-payer-verify" />
          ) : null}
          {verifyNote ? (
            <Note style={styles.gap} testID="fee-payer-verify-note">
              {verifyNote}
            </Note>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}

function balanceLabel(balance: FeePayerBalance | null): string {
  if (!balance) return 'Reading';
  if (balance.state === 'funded') return `${figure(balanceUnits(balance.xlm))} XLM`;
  if (balance.state === 'unfunded') return 'Nothing yet';
  return 'Not read just now';
}

const styles = StyleSheet.create({
  gap: { marginTop: 14 },
  code: { marginTop: 20, marginBottom: 14 },
  copy: { alignSelf: 'center', marginTop: 14 },
});
