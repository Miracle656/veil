import React, { useCallback, useRef } from 'react';
import {
  Animated,
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import * as Haptics from 'expo-haptics';

import { useReduceMotion } from '../../hooks/useReduceMotion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export type PressableScaleProps = {
  children: React.ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  haptic?: boolean;
  /** Forwarded to the underlying Pressable. */
  accessibilityRole?: PressableProps['accessibilityRole'];
  accessibilityState?: PressableProps['accessibilityState'];
  accessibilityLabel?: PressableProps['accessibilityLabel'];
  testID?: string;
  style?: StyleProp<ViewStyle>;
} & Omit<
  PressableProps,
  'children' | 'onPress' | 'onPressIn' | 'onPressOut' | 'disabled' | 'style'
>;

/**
 * A shared Pressable that animates a short scale + opacity change on press in
 * and press out using React Native's Animated on the native driver.
 *
 * - `haptic` (opt-in) fires a light haptic on press; errors are swallowed.
 * - Disabled controls do not animate or vibrate.
 * - When "reduce motion" is on, scale is skipped and only an opacity change
 *   is animated.
 */
export function PressableScale({
  children,
  onPress,
  disabled = false,
  haptic = false,
  accessibilityRole,
  accessibilityState,
  accessibilityLabel,
  testID,
  style,
  ...rest
}: PressableScaleProps) {
  const scale = useRef(new Animated.Value(1)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const reduceMotion = useReduceMotion();

  const animateTo = useCallback(
    (toScale: number, toOpacity: number) => {
      const animations: Animated.CompositeAnimation[] = [];
      if (!reduceMotion) {
        animations.push(
          Animated.timing(scale, {
            toValue: toScale,
            duration: toScale < 1 ? 120 : 180,
            useNativeDriver: true,
          }),
        );
      }
      animations.push(
        Animated.timing(opacity, {
          toValue: toOpacity,
          duration: toScale < 1 ? 120 : 180,
          useNativeDriver: true,
        }),
      );
      Animated.parallel(animations).start();
    },
    [opacity, reduceMotion, scale],
  );

  const handlePressIn = useCallback(() => {
    if (disabled) return;
    if (haptic) {
      void Haptics.selectionAsync().catch(() => undefined);
    }
    animateTo(0.98, 0.85);
  }, [animateTo, disabled, haptic]);

  // Not skipped when disabled: a button that turns disabled while it is held
  // must still return to its full size.
  const handlePressOut = useCallback(() => animateTo(1, 1), [animateTo]);

  // The caller's style and the animation sit on the Pressable itself, so a
  // `flex` or a percentage width still reaches the element that is laid out.
  // `style` comes last, so a disabled button keeps its own opacity.
  return (
    <AnimatedPressable
      {...rest}
      accessibilityRole={accessibilityRole}
      accessibilityState={accessibilityState}
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      testID={testID}
      style={[{ transform: [{ scale }], opacity }, style]}
    >
      {children}
    </AnimatedPressable>
  );
}
