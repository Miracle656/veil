import { StyleSheet, View } from 'react-native';

import { Mark, useMeasures, useRolesOf } from '../kit';
import { Silver } from '../kit/Silver';

/** The little silver card beside "Send money". A narrow phone has no room for it. */
export function LittleCard() {
  const { narrow } = useMeasures();
  const { text } = useRolesOf('silver');
  if (narrow) return null;
  return (
    <View style={styles.tilt} importantForAccessibility="no-hide-descendants">
      <Silver round={5} style={styles.card}>
        <View style={styles.mark}>
          <Mark size={18} color={text} />
        </View>
      </Silver>
    </View>
  );
}

const styles = StyleSheet.create({
  tilt: { marginLeft: 7, transform: [{ rotate: '-7deg' }], flexShrink: 0 },
  card: { width: 46, height: 31 },
  mark: { position: 'absolute', right: 3, top: 3 },
});
