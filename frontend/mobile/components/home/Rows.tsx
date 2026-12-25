import { StyleSheet, View } from 'react-native';

import { Reading, Shape } from '../kit';

/** The shape of rows that are being read. */
export function Rows({ count = 2 }: { count?: number }) {
  return (
    <Reading>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={styles.row}>
          <View style={styles.words}>
            <Shape width="52%" />
            <Shape width="34%" height={13} />
          </View>
          <Shape width={72} height={26} />
        </View>
      ))}
    </Reading>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 54 },
  words: { flex: 1, gap: 9 },
});
