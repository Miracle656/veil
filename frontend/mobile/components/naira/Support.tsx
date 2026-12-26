import { StyleSheet, View } from 'react-native';

import { SUPPORT_EMAIL, writeToSupport } from '../../lib/support';
import { SmallButton, Words } from '../kit';
import { copy } from './parts';

/** What to do with a reference: write to Veil's support. The mail opens with the reference in it; without a mail app the address is copied. */
export function Support({ reference, before, after }: { reference: string; /** What stands before "write to support@…". */ before?: string; after?: string }) {
  const write = async () => {
    if (!(await writeToSupport(reference))) copy(SUPPORT_EMAIL, 'This phone has no mail app. The address is copied.');
  };
  return (
    <View style={styles.all}>
      <Words as="detail" muted>{[before, `Write to Veil’s support at ${SUPPORT_EMAIL} and give this reference.`, after].filter(Boolean).join(' ')}</Words>
      <SmallButton outline label="Write to support" onPress={() => void write()} style={styles.button} testID="write-to-support" />
    </View>
  );
}

const styles = StyleSheet.create({ all: { gap: 12 }, button: { alignSelf: 'flex-start' } });
