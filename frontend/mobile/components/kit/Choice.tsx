import { StyleSheet, View } from 'react-native';

import { useGround } from './ground';
import { Press } from './Press';
import { Words } from './Words';

/** One of several, to choose: a round mark, a name, and a word at its end. 56 high. Put them in a View with `accessibilityRole="radiogroup"`. */
export function Choice({ name, detail, chosen, first, onPress, disabled, testID }: { name: string; detail?: string; chosen: boolean; first?: boolean; onPress: () => void; disabled?: boolean; testID?: string }) {
  const ground = useGround();
  return (
    <Press
      role="radio"
      state={{ selected: chosen, checked: chosen }}
      haptic
      label={detail ? `${name}. ${detail}` : name}
      onPress={onPress}
      disabled={disabled}
      style={[styles.choice, !first && { borderTopWidth: 1, borderTopColor: ground.line }]}
      testID={testID}
    >
      <View style={[styles.ring, { borderColor: ground.text }]}>{chosen ? <View style={[styles.dot, { backgroundColor: ground.text }]} /> : null}</View>
      <Words as="name" style={styles.grow}>{name}</Words>
      {detail ? <Words as="label" num>{detail}</Words> : null}
    </Press>
  );
}

const styles = StyleSheet.create({
  choice: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8 },
  ring: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 12, height: 12, borderRadius: 6 },
  grow: { flex: 1 },
});
