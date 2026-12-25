import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { TARGET, TIME } from '../../theme/measures';
import { useGround } from './ground';
import { go } from './motion';
import { Press } from './Press';

/** On or off. The track fills with the colour of the buttons here. */
export function Switch({ value, onChange, label, disabled, testID }: { value: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean; testID?: string }) {
  const ground = useGround();
  const calm = useReduceMotion();
  const k = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    k.value = go(value ? 1 : 0, TIME.pill, calm);
  }, [value, calm, k]);
  const fill = useAnimatedStyle(() => ({ opacity: k.value }));
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: 20 * k.value }] }));
  const over = useAnimatedStyle(() => ({ opacity: k.value }));
  return (
    <Press role="switch" label={label} state={{ checked: value }} disabled={disabled} haptic onPress={() => onChange(!value)} sink={1} testID={testID} style={[styles.target, disabled && styles.off]}>
      <View style={[styles.track, { backgroundColor: ground.pill, borderColor: ground.outline }]}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.fill, { backgroundColor: ground.thumb }, fill]} />
        <Animated.View style={[styles.thumb, { backgroundColor: ground.text }, thumb]}>
          <Animated.View style={[StyleSheet.absoluteFill, styles.round, { backgroundColor: ground.onThumb }, over]} />
        </Animated.View>
      </View>
    </Press>
  );
}

const styles = StyleSheet.create({
  target: { width: 56, height: TARGET, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.5 },
  track: { width: 52, height: 32, borderRadius: 16, borderWidth: 1.5, justifyContent: 'center' },
  fill: { margin: -1.5, borderRadius: 16 },
  thumb: { width: 22, height: 22, borderRadius: 11, marginLeft: 3.5 },
  round: { borderRadius: 11 },
});
