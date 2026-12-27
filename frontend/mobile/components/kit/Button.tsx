import { Children, useLayoutEffect, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { BUTTON, TARGET } from '../../theme/measures';
import { useGround } from './ground';
import { Icon, type IconName } from './Icon';
import { Press } from './Press';
import { Words } from './Words';

type ButtonProps = {
  label: string;
  onPress?: () => void;
  /** With an edge instead of a fill: the second of two. */
  outline?: boolean;
  icon?: IconName;
  /** Grey, and it cannot be pressed. Its words say why: "Type an amount". */
  disabled?: boolean;
  /** Something is under way: a small wheel before the words, and no second press. */
  busy?: boolean;
  /** When the words are not enough for TalkBack. */
  spoken?: string;
  hint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

function Base({ label, onPress, outline, icon, disabled, busy, spoken, hint, style, testID, size }: ButtonProps & { size: 'big' | 'small' }) {
  const ground = useGround();
  const small = size === 'small';
  const words = disabled ? ground.muted : outline ? ground.text : ground.onButton;
  return (
    <Press
      onPress={onPress}
      disabled={disabled || busy}
      label={spoken ?? label}
      hint={hint}
      state={{ busy: !!busy }}
      testID={testID}
      style={[
        small ? styles.small : styles.big,
        disabled && !outline
          ? { backgroundColor: ground.line }
          : outline
            ? { borderWidth: 1.5, borderColor: disabled ? ground.line : ground.outline }
            : { backgroundColor: ground.button },
        style,
      ]}
    >
      {busy ? <Wheel color={words} /> : icon ? <Icon name={icon} size={20} weight={2} color={words} /> : null}
      <Words as={small ? 'smallButton' : 'button'} color={words} align="center" style={styles.words}>
        {label}
      </Words>
    </Press>
  );
}

/** The one thing a screen is for. 56 high, across the foot. */
export const Button = (props: ButtonProps) => <Base {...props} size="big" />;
/** 48 high, as wide as its words. */
export const SmallButton = (props: ButtonProps) => <Base {...props} size="small" />;

/** Two buttons side by side: the way out on the left, the way in on the right. */
export const Pair = ({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) => (
  <View style={[styles.pair, style]}>
    {Children.map(children, (child) => (child ? <View style={styles.half}>{child}</View> : null))}
  </View>
);

/** An icon to press, 48 x 48. `ring` draws its edge: − and +. */
export function IconButton({
  icon,
  label,
  onPress,
  ring,
  disabled,
  size = 24,
  weight,
  haptic,
  style,
  testID,
}: {
  icon: IconName;
  /** What it does, for TalkBack. */
  label: string;
  onPress?: () => void;
  ring?: boolean;
  disabled?: boolean;
  size?: number;
  weight?: number;
  haptic?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const ground = useGround();
  return (
    <Press
      label={label}
      onPress={onPress}
      disabled={disabled}
      haptic={haptic}
      sink={0.94}
      testID={testID}
      style={[styles.icon, ring && { borderWidth: 1.5, borderColor: disabled ? ground.line : ground.outline }, style]}
    >
      <Icon name={icon} size={size} weight={weight} color={disabled ? ground.outline : undefined} />
    </Press>
  );
}

/** Words with a line under them: "Show the address again", "See it on Stellar's ledger". */
export function TextLink({
  label,
  onPress,
  icon,
  hint,
  style,
  testID,
}: {
  label: string;
  onPress?: () => void;
  icon?: IconName;
  hint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const ground = useGround();
  return (
    <Press role="link" label={label} hint={hint} onPress={onPress} style={[styles.link, style]} testID={testID}>
      <View style={[styles.underline, { borderBottomColor: ground.text }]}>
        <Words as="label">{label}</Words>
      </View>
      {icon ? <Icon name={icon} size={18} weight={2} /> : null}
    </Press>
  );
}

/** The wheel of a button. It stands still with reduced motion; the words say what goes on. */
function Wheel({ color }: { color: string }) {
  const calm = useReduceMotion();
  const turn = useSharedValue(0);
  // Before the screen is drawn without it, so that it never turns after it has gone.
  useLayoutEffect(() => {
    if (calm) return;
    turn.value = withRepeat(withTiming(360, { duration: 800, easing: Easing.linear }), -1);
    return () => cancelAnimation(turn);
  }, [turn, calm]);
  const turning = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));
  return (
    <View style={styles.wheel} importantForAccessibility="no-hide-descendants">
      <View style={[StyleSheet.absoluteFill, styles.rim, { borderColor: color, opacity: 0.3 }]} />
      <Animated.View style={[StyleSheet.absoluteFill, styles.rim, { borderColor: 'transparent', borderTopColor: color }, turning]} />
    </View>
  );
}

const styles = StyleSheet.create({
  big: { minHeight: BUTTON, borderRadius: BUTTON, paddingHorizontal: 24, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  half: { flex: 1 },
  small: { minHeight: TARGET, borderRadius: TARGET, paddingHorizontal: 20, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  words: { flexShrink: 1 },
  pair: { flexDirection: 'row', gap: 10 },
  icon: { width: TARGET, height: TARGET, borderRadius: TARGET / 2, alignItems: 'center', justifyContent: 'center' },
  link: { minHeight: TARGET, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8 },
  underline: { borderBottomWidth: 1.5, paddingBottom: 2 },
  wheel: { width: 20, height: 20 },
  rim: { borderRadius: 10, borderWidth: 2.5 },
});
