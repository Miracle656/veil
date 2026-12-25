/**
 * Lock: how long the app may lie open without a touch before it locks
 * (lib/appLock.ts). A choice holds at once, also for a countdown that is running. What
 * is the same whatever is chosen stands above it.
 */
import { StyleSheet, View } from 'react-native';

import { Note } from '../../components/kit';
import { Choice, Group, Page, Text } from '../../components/settings/parts';
import { useAppLock } from '../../hooks/useAppLock';
import { LOCK_TIMEOUT_OPTIONS } from '../../lib/appLock';

export default function LockSettingsScreen() {
  const { timeout, selectTimeout } = useAppLock();
  return (
    <Page title="Lock" testID="security-screen">
      <Text>Veil asks for your phone’s lock every time you open it, and when you come back after more than a minute. When you leave it, your money is covered at once.</Text>
      <Group>When it stays open</Group>
      <Text muted>How long nobody has to touch it before it locks by itself.</Text>
      <Choice
        label="Lock by itself"
        options={LOCK_TIMEOUT_OPTIONS.map((option) => ({ value: option, name: option === 'never' ? 'Never' : `After ${option} minutes` }))}
        value={timeout}
        onPick={selectTimeout}
      />
      {timeout === 'never' ? (
        <View style={styles.note}>
          <Note>It stays open for as long as you leave it open. Whoever picks up this phone then can use your wallet.</Note>
        </View>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({ note: { marginTop: 16 } });
