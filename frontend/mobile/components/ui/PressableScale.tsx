import React, { useCallback, useEffect, useRef } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import * as Haptics from 'expo-haptics';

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
} & Omit<PressableProps, 'onPress' | 'disabled' | 'style'>;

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
  const reduceMotionRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (!cancelled) reduceMotionRef.current = enabled;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const animateTo = useCallback(
    (toScale: number, toOpacity: number) => {
      if (disabled) return;
      const reduceMotion = reduceMotionRef.current;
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
    [disabled, opacity, scale],
  );

  const handlePressIn = useCallback(() => {
    if (disabled) return;
    if (haptic) {
      void Haptics.selectionAsync().catch(() => undefined);
    }
    animateTo(0.98, 0.85);
  }, [animateTo, disabled, haptic]);

  const handlePressOut = useCallback(() => {
    if (disabled) return;
    animateTo(1, 1);
  }, [animateTo, disabled]);

  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      accessibilityState={accessibilityState}
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      testID={testID}
      {...rest}
    >
      <Animated.View
        style={[
          {
            transform: [{ scale }],
            opacity,
          },
          style,
        ]}
      >
        {children}
      </Animated.View>
    </Pressable>
  );
}