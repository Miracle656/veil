import { StyleSheet, View } from 'react-native';

import { factsToKnow, type DepositsNow } from '../../services/deposits';
import { Hairline, Sheet, Words } from '../kit';

export const GOOD_TO_KNOW = 'Good to know';

/** What to know before an address of one's own is given away. */
export function Facts({ network }: { network: DepositsNow['network'] }) {
  return (
    <View style={styles.all} testID="good-to-know">
      {factsToKnow(network).map((fact, i) => (
        <View key={fact}>
          {i ? <Hairline /> : null}
          <Words style={styles.fact}>{fact}</Words>
        </View>
      ))}
    </View>
  );
}

export function GoodToKnow({ visible, network, onClose }: { visible: boolean; network: DepositsNow['network']; onClose: () => void }) {
  return (
    <Sheet visible={visible} onClose={onClose} title={GOOD_TO_KNOW}>
      <Facts network={network} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  all: { marginTop: 4 },
  fact: { paddingVertical: 12 },
});
