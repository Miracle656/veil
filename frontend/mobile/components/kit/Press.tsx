import type { ReactNode, Ref } from 'react';
import { Pressable, type Insets, type PressableProps, type StyleProp, type View, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { TIME } from '../../theme/measures';
import { go } from './motion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** The one small tap in the hand this app gives. It never throws and never waits. */
export const tick = () => void Haptics.selectionAsync().catch(() => undefined);

export type PressProps = {
  children?: ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  /** What TalkBack says. Needed when there are no words inside. */
  label?: string;
  hint?: string;
  role?: PressableProps['accessibilityRole'];
  state?: PressableProps['accessibilityState'];
  disabled?: boolean;
  /** A tap in the hand, for choices. */
  haptic?: boolean;
  hitSlop?: number | Insets;
  /** How far it sinks. 1: not at all. */
  sink?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  ref?: Ref<View>;
};

/** Anything that is pressed. It sinks to 98% under the finger. */
export function Press({ children, onPress, onLongPress, label, hint, role = 'button', state, disabled, haptic, hitSlop, sink = 0.98, style, testID, ref }: PressProps) {
  const calm = useReduceMotion();
  const down = useSharedValue(0);
  const sinking = useAnimatedStyle(() => ({ transform: [{ scale: 1 - (1 - sink) * down.value }] }));
  return (
    <AnimatedPressable
      ref={ref}
      accessible
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ ...state, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => {
        if (haptic) tick();
        onPress?.();
      }}
      onLongPress={onLongPress}
      onPressIn={() => {
        down.value = go(1, TIME.press, calm);
      }}
      onPressOut={() => {
        down.value = go(0, TIME.press, calm);
      }}
      hitSlop={hitSlop}
      testID={testID}
      style={[style, sinking]}
    >
      {children}
    </AnimatedPressable>
  );
}
