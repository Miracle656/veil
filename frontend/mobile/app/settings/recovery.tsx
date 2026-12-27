/**
 * Recovery coverage — which of the three ways back into this wallet are ready.
 *
 * Branded like the rest of settings: a back chevron and a Lora title through
 * FlowHeader, and theme colours rather than the raw weights this screen used to
 * draw itself with. It had no header at all, so it was reachable and then not
 * leavable except by the system gesture.
 *
 * The passkey check also says more than it used to. `retryRecoveryBinding`
 * returns `failed` both for a genuine one-off error and for a wallet whose
 * credential id this device cannot see, and the screen rendered both as "Could
 * not check this passkey. Try again." — advice that, in the second case, could
 * never work no matter how many times it was followed. A check that fails twice
 * now stops telling the user to repeat it and points at the backup instead.
 *
 * The result of a successful check is read back from storage, not held in this
 * component alone. It used to live only in `useState`, so a passkey that had
 * just been confirmed — tick and all — was reported as "Not checked yet" the
 * moment the screen was left and reopened, which reads as the check having
 * silently failed. There is no new flag: a successful check is exactly what
 * `recordFeePayerSource(address, 'prf')` already writes, keyed to the
 * fee-payer address so a later key change cannot inherit the tick. A result
 * from this session still wins over the record, so a check that fails now is
 * not overruled by a check that passed before.
 */

import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Keypair } from '@stellar/stellar-sdk';

import { Address, Button, Icon, Note, Reading, sayBriefly, SmallButton, TextLink, useGround, Words } from '../../components/kit';
import { OldAddressCard } from '../../components/OldAddressCard';
import { Go, Group, Page, Text } from '../../components/settings/parts';
import { getLastBackupExportedAt } from '../../lib/backupFile';
import { getFeePayerInfo } from '../../lib/feePayerSource';
import { listRecoveryServerUrls } from '../../lib/recovery';
import { deriveRecoveryStatus, isStaysBehind, keyIsOnlyHere, prfStateFromSource, type PrfRecoveryState, type RecoveryMechanism, type RecoveryStatus } from '../../lib/recoveryStatus';
import { checkPasskeyRecoveryDetails } from '../../lib/recoveryStatusActions';
import { walletKind } from '../../lib/secretExport';
import { getSignerSecret, getWalletAddress } from '../../lib/walletStore';
import { say } from '../../services/say';

/** The three ways by the names a person has for them. */
const WAYS: Record<RecoveryMechanism['key'], string> = { prf: 'Your passkey', backup: 'A recovery file', servers: 'Recovery servers' };
const ABOUT: Partial<Record<RecoveryMechanism['key'], [ready: string, not: string]>> = {
  backup: ['A file was saved from this phone. Keep it where you still reach it without this phone.', 'One file, closed with a passphrase, that finds this wallet again.'],
  servers: ['When every phone is lost, they can let a new passkey in, after seven days.', 'None are known for this wallet. They let a new passkey in when every phone is lost.'],
};
const DO: Record<RecoveryMechanism['key'], string> = { prf: 'Check it', backup: 'Save a file', servers: 'I have some' };
/** The spending account can be moved once it has a little more XLM. */
const needsXlm = (state: PrfRecoveryState) => state === 'destination-reserve' || state === 'too-little-for-fee';

export default function RecoverySettingsScreen() {
  const router = useRouter();
  const [status, setStatus] = useState<RecoveryStatus | null>(null);
  const [prf, setPrf] = useState<PrfRecoveryState>('unverified');
  const [shortfallXlm, setShortfallXlm] = useState<number | undefined>(undefined);
  const [spendingAddress, setSpendingAddress] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * How many times the passkey check has come back unsuccessful. One failure is
   * worth retrying; a second means retrying is not the answer, and saying so is
   * the difference between a hint and a loop. A question that was closed, or that
   * the phone lost, says nothing about the passkey and is not counted.
   */
  const [failedChecks, setFailedChecks] = useState(0);
  const [kind, setKind] = useState<ReturnType<typeof walletKind> | null>(null);
  const [wallet, setWallet] = useState<string | null>(null);
  const [old, setOld] = useState(false);
  /** The key of the spending account is on this phone alone: a recovery file does not hold it. */
  const [onlyHere, setOnlyHere] = useState(false);

  const refresh = useCallback(async () => {
    const [walletAddress, signerSecret, backupLastExportedAt, servers, feePayer] = await Promise.all([
      getWalletAddress(),
      getSignerSecret(),
      getLastBackupExportedAt(),
      listRecoveryServerUrls(),
      getFeePayerInfo().catch(() => null),
    ]);
    setKind(walletKind(walletAddress));
    setWallet(walletAddress);
    let addr: string | null = feePayer?.address ?? null;
    if (!addr && signerSecret) {
      try {
        addr = Keypair.fromSecret(signerSecret).publicKey();
      } catch {
        addr = null;
      }
    }
    setSpendingAddress(addr);
    // What was written down when it was made, until it is asked here.
    const known = prf === 'unverified' ? prfStateFromSource(feePayer?.source) : prf;
    setOnlyHere(keyIsOnlyHere(known) || failedChecks >= 2);
    setStatus(
      deriveRecoveryStatus({
        walletAddress,
        signerSecret,
        prf: known,
        backupLastExportedAt,
        recoveryServerCount: servers.length,
        prfFailedChecks: failedChecks,
        moveShortfallXlm: shortfallXlm,
      })
    );
  }, [prf, failedChecks, shortfallXlm]);

  // Also when somebody comes back from saving a file.
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const checkPrf = async () => {
    setChecking(true);
    setError(null);
    try {
      const outcome = await checkPasskeyRecoveryDetails();
      setPrf(outcome.state);
      setShortfallXlm(outcome.shortfallXlm);
      // To take something out first is no failure of the passkey.
      setFailedChecks((n) => (outcome.state === 'ready' ? 0 : outcome.state === 'cancelled' || isStaysBehind(outcome.state) ? n : n + 1));
      if (needsXlm(outcome.state)) {
        const secret = await getSignerSecret();
        if (secret) {
          try {
            setSpendingAddress(Keypair.fromSecret(secret).publicKey());
          } catch {
            // Keep existing address
          }
        }
      }
    } catch (cause) {
      setFailedChecks((n) => n + 1);
      setError(say(cause));
    } finally {
      setChecking(false);
    }
  };

  return (
    <Page title="Ways back in" testID="recovery-screen">
      <Text>{kind === 'keypair' ? 'If this phone is lost, this brings you back to your money.' : 'If this phone is lost, one of these brings you back to your money. One is good. Two are better.'}</Text>
      {!status ? <Reading /> : null}
      {status?.mechanisms
        // A bare key comes back with that key and with nothing else.
        .filter((way) => kind !== 'keypair' || way.key === 'prf')
        .map((way, i) => {
        const check = way.key === 'prf' && !!way.needsCheck;
        const saveKey = way.key === 'prf' && onlyHere;
        const bare = way.key === 'prf' && kind === 'keypair';
        const go = () => {
          if (bare) router.push('/settings/reveal-secret');
          else if (check) void checkPrf();
          else if (saveKey) router.push('/settings/reveal-secret?subject=spending');
          else router.push(way.key === 'servers' ? '/recover' : '/settings/backup');
        };
        return (
          <Way
            key={way.key}
            id={way.key}
            first={i === 0}
            name={bare ? 'Its secret key' : WAYS[way.key]}
            ready={way.ready}
            says={bare ? 'It is on this phone and nowhere else. Write it down where only you find it.' : way.detail ?? `${ABOUT[way.key]?.[way.ready ? 0 : 1] ?? ''}${onlyHere && way.key === 'backup' ? ' The key of your spending account is not in it.' : ''}`}
            does={bare ? 'Show its key' : check ? (checking ? 'Waiting' : DO.prf) : saveKey ? 'Save its key' : way.key === 'prf' ? DO.backup : DO[way.key]}
            busy={check && checking}
            onPress={go}
            also={check && saveKey ? { does: 'Save its key', onPress: () => router.push('/settings/reveal-secret?subject=spending') } : undefined}
          />
        );
      })}

      {needsXlm(prf) && spendingAddress ? (
        <View testID="recovery-topup-card" style={styles.more}>
          <Words as="heading">Send it a little XLM</Words>
          <Text>{`About ${shortfallXlm ?? 1} more XLM on your spending account, then check again:`}</Text>
          <Address testID="recovery-spending-address" label="Your spending account">
            {spendingAddress}
          </Address>
          <View style={styles.two}>
            <SmallButton
              label="Copy address"
              outline
              icon="copy"
              testID="recovery-copy-address"
              onPress={() => {
                void Clipboard.setStringAsync(spendingAddress);
                sayBriefly('The address is copied.');
              }}
            />
            <SmallButton label="Check again" busy={checking} onPress={() => void checkPrf()} testID="recovery-check-again" />
          </View>
        </View>
      ) : null}

      {failedChecks >= 2 ? (
        <Note style={styles.more} testID="recovery-stop">
          Asking this passkey again gets the same answer. Save the key of your spending account instead.
        </Note>
      ) : null}
      {error ? (
        <Note tone="bad" style={styles.more}>
          {error}
        </Note>
      ) : null}

      {wallet && kind !== 'keypair' ? (
        <>
          <Group>The address of this wallet</Group>
          <Address testID="recovery-wallet-address" label="The address of this wallet">
            {wallet}
          </Address>
          <Text>You need it to sign in on another phone, and for recovery servers. To be paid, use Receive: that is another address.</Text>
          <SmallButton
            label="Copy address"
            outline
            icon="copy"
            testID="recovery-copy-wallet-address"
            onPress={() => {
              void Clipboard.setStringAsync(wallet);
              sayBriefly('The address of your wallet is copied.');
            }}
          />
        </>
      ) : null}

      <Group>More</Group>
      <Go first name="Recovery file" detail="Save one, or bring a wallet back from one" onPress={() => router.push('/settings/backup')} testID="recovery-file" />
      {old ? null : <TextLink label="I sent money to an old address" onPress={() => setOld(true)} testID="recovery-old" />}
      {old ? <OldAddressCard /> : null}
    </Page>
  );
}

function Way({ id, name, says, ready, does, busy, first, onPress, also }: { id: string; name: string; says: string; ready: boolean; does: string; busy: boolean; first: boolean; onPress: () => void; also?: { does: string; onPress: () => void } }) {
  const { line, up } = useGround();
  return (
    <View testID={`recovery-${id}`} style={[styles.way, !first && { borderTopWidth: 1, borderTopColor: line }]}>
      <View style={styles.name}>
        <Words as="name">{name}</Words>
        {ready ? (
          <View style={styles.ready}>
            <Icon name="check" size={20} weight={2.6} color={up} />
            <Words as="label" color={up}>
              Ready
            </Words>
          </View>
        ) : null}
      </View>
      <Words as="detail" muted testID={`recovery-${id}-detail`}>
        {says}
      </Words>
      {ready ? null : (
        <Button label={does} outline busy={busy} onPress={onPress} style={styles.button} testID={busy || does === DO.prf ? 'recovery-prf-check' : `recovery-${id}-action`} />
      )}
      {ready || !also ? null : <TextLink label={also.does} onPress={also.onPress} testID={`recovery-${id}-also`} />}
    </View>
  );
}

const styles = StyleSheet.create({
  way: { paddingVertical: 14, gap: 4 },
  name: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  ready: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  button: { marginTop: 8, minHeight: 48 },
  more: { marginTop: 14 },
  two: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },
});
