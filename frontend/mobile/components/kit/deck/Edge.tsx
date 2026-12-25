import { StyleSheet, View } from 'react-native';

import { CARD_EDGE } from '../../../theme/grounds';
import { CORNER } from '../../../theme/measures';

/**
 * The line along the top of a card that lies on another of its colour. A whole border
 * of which only the top is seen: with three sides Android leaves dots in the corners.
 */
export const Edge = () => (
  <View pointerEvents="none" style={styles.top}>
    <View style={styles.border} />
  </View>
);

const styles = StyleSheet.create({
  top: { position: 'absolute', left: 0, right: 0, top: 0, height: CORNER.block, overflow: 'hidden' },
  border: { height: 3 * CORNER.block, borderRadius: CORNER.block, borderWidth: 1.5, borderColor: CARD_EDGE },
});
