import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { getFeePayerInfo } from '../../lib/feePayerSource';
import { spendingAccountWarning, type SpendingAccountWarning } from '../../lib/spendingAccountWarning';
import { getWalletAddress } from '../../lib/walletStore';
import { CORNER } from '../../theme/measures';
import { On, SmallButton, TextLink, useRolesOf, Words } from '../kit';

/**
 * That the spending account would be lost with the phone, straight under the balance
 * it is about. Nothing for a wallet that is safe. It looks again each time Home comes
 * to the front, so it is gone when the account has been secured.
 */
export function BackedUp() {
  const router = useRouter();
  const [warning, setWarning] = useState<SpendingAccountWarning | null>(null);
  useFocusEffect(
    useCallback(() => {
      let here = true;
      // What cannot be read says neither that it is safe nor that it is not: what was shown stays.
      Promise.all([getWalletAddress(), getFeePayerInfo()])
        .then(([wallet, info]) => {
          if (here) setWarning(spendingAccountWarning(wallet, info?.source ?? null));
        })
        .catch(() => undefined);
      return () => {
        here = false;
      };
    }, []),
  );
  const on = warning?.level === 'danger' ? 'coral' : 'sand';
  const { bg } = useRolesOf(on);
  if (!warning) return null;
  return (
    <On on={on}>
      <View style={[styles.note, { backgroundColor: bg }]} testID="spending-account-warning">
        <Words as="name">{warning.title}</Words>
        <Words as="detail">{warning.body}</Words>
        <SmallButton label={warning.primary} onPress={() => router.push('/settings/recovery')} style={styles.button} testID="spending-account-warning-primary" />
        {warning.secondary ? <TextLink label={warning.secondary} onPress={() => router.push('/settings/reveal-secret?subject=spending' as never)} testID="spending-account-warning-secondary" /> : null}
      </View>
    </On>
  );
}

const styles = StyleSheet.create({
  note: { borderRadius: CORNER.note, padding: 18, gap: 8, marginTop: 4 },
  button: { marginTop: 4, alignSelf: 'flex-start' },
});
