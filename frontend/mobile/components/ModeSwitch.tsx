import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Reanimated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import * as Haptics from 'expo-haptics';

import { useReduceMotion } from '../hooks/useReduceMotion';
import { useTheme } from '../hooks/useTheme';
import { useWalletMode } from '../hooks/useWalletMode';
import type { ThemeColors } from '../lib/theme';
import { getWalletMode, type WalletMode } from '../lib/walletMode';
import { fontFamily } from '../theme/typography';

const OPTIONS: { mode: WalletMode; label: string; hint: string }[] = [
  { mode: 'basic', label: 'Basic', hint: 'The everyday wallet.' },
  { mode: 'defi', label: 'DeFi', hint: 'Adds perps, stocks, yield and cross-chain.' },
];
const MODES: readonly WalletMode[] = ['basic', 'defi'];

/** Gap between the track's edge and the thumb. */
const PAD = 3;
const BORDER = 1;
/** Where the first half starts, measured from the track's outer edge. */
const INSET = BORDER + PAD;

/** How far below the top of the screen the floating switch stops. */
export const MODE_SWITCH_PIN_TOP = 8;
/** The switch's height at the default text size, used until it is measured. */
export const MODE_SWITCH_HEIGHT = 38;

/** The thumb settling into a half: quick, with the faintest give. */
const SETTLE = { duration: 380, dampingRatio: 0.78 } as const;
/** The thumb following a finger: firm enough to keep up, without wobble. */
const FOLLOW = { duration: 140, dampingRatio: 1 } as const;
/** The thumb sinks a little under a finger. */
const PRESSED_SCALE = 0.96;
/** How much wider the thumb grows halfway through a slide. */
const STRETCH = 0.08;
/** A drag let go this far above or below the switch changes nothing. */
const CANCEL_DISTANCE = 44;
/** Seconds of a flick's speed counted towards where the thumb lands. */
const FLICK = 0.1;
/** A screen-reader action, so TalkBack and VoiceOver can choose a half. */
const ACTIVATE = [{ name: 'activate' as const }];

/** Which half a finger at `x`, measured from the track's outer edge, is on. */
export function segmentAt(x: number, half: number): number {
  'worklet';
  return x < INSET + half ? 0 : 1;
}

/**
 * Where a finger at `x` puts the thumb, centred under it: 0 is Basic, 1 is
 * DeFi. Past either end the thumb gives a quarter of the way, so it can be
 * pulled a little but not off the track.
 */
export function thumbAt(x: number, half: number): number {
  'worklet';
  if (half <= 0) return 0;
  const p = (x - INSET) / half - 0.5;
  if (p < 0) return p * 0.25;
  if (p > 1) return 1 + (p - 1) * 0.25;
  return p;
}

/**
 * The Basic | DeFi switch: a small segmented pill that moves like a system
 * control.
 *
 * Touch is handled on the UI thread, so the thumb answers the finger at once,
 * however busy the page is with the change that follows:
 * - a finger on the thumb sinks it a little, and a finger on the other half
 *   dims that word;
 * - a tap sends the thumb across on a spring, and the mode changes as it goes;
 * - a drag carries the thumb under the finger, and letting go lands it on the
 *   nearer half, or the one a flick points at. Let go well above or below the
 *   switch and nothing changes.
 * The words take their colour from the thumb's position, so the gold travels
 * with the thumb. Both halves take the width of the wider word, so the thumb
 * slides without changing size.
 *
 * Under reduced motion the thumb moves without springing or stretching. When
 * the stored choice arrives after the first paint it jumps, because that is
 * the app catching up rather than the person doing something.
 *
 * On the home screen it floats over the page: see FloatingModeSwitch.
 */
export function ModeSwitch({
  style,
  onLayout,
}: {
  style?: StyleProp<ViewStyle>;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const { mode, setMode, isHydrated } = useWalletMode();
  const reduceMotion = useReduceMotion();
  const index = mode === 'defi' ? 1 : 0;

  // Each half's measured width, and the wider of the two once both are in.
  // 0 until then: the thumb is not drawn, and the gold word marks the mode.
  const widths = useRef<Record<WalletMode, number>>({ basic: 0, defi: 0 });
  const [half, setHalf] = useState(0);
  const halfWidth = useSharedValue(0);
  const trackHeight = useSharedValue(MODE_SWITCH_HEIGHT);

  // Where the thumb is: 0 on Basic, 1 on DeFi, in between while it moves.
  const position = useSharedValue(index);
  // The chosen half as the gestures see it, ahead of the store by a frame.
  const chosen = useSharedValue(index);
  // 1 while a finger holds the thumb.
  const pressed = useSharedValue(0);
  // 1 while a finger rests on that half without holding the thumb.
  const dimBasic = useSharedValue(0);
  const dimDefi = useSharedValue(0);
  // The half the thumb was last sent to, so a choice made here is not
  // animated a second time when it comes back through the store.
  const shown = useRef(index);
  const wasHydrated = useRef(isHydrated);

  // Follow changes made elsewhere: the stored choice arriving, or another
  // screen changing the mode.
  useEffect(() => {
    const fromStorage = !wasHydrated.current && isHydrated;
    wasHydrated.current = isHydrated;
    chosen.value = index;
    if (shown.current === index) return;
    shown.current = index;
    position.value = reduceMotion || fromStorage ? index : withSpring(index, SETTLE);
  }, [index, isHydrated, reduceMotion, position, chosen]);

  // A half grows to `half` but never shrinks below its own word, so a larger
  // text size reports a wider half here and both follow it.
  const measure = (which: WalletMode) => (e: LayoutChangeEvent) => {
    widths.current[which] = e.nativeEvent.layout.width;
    const { basic, defi } = widths.current;
    if (basic > 0 && defi > 0) {
      const widest = Math.max(basic, defi);
      halfWidth.value = widest;
      setHalf(widest);
    }
  };

  const onTrackLayout = (e: LayoutChangeEvent) => {
    trackHeight.value = e.nativeEvent.layout.height;
    onLayout?.(e);
  };

  // Makes the choice once the thumb is on its way. Runs on the JS thread.
  const commit = useCallback(
    (to: number) => {
      const next = MODES[to];
      if (!next) return;
      shown.current = to;
      if (next === getWalletMode()) return;
      setMode(next);
      void Haptics.selectionAsync().catch(() => undefined);
    },
    [setMode],
  );

  // For a screen reader, which chooses a half without touching it.
  const choose = (next: WalletMode) => {
    const to = MODES.indexOf(next);
    chosen.value = to;
    position.value = reduceMotion ? to : withSpring(to, SETTLE);
    commit(to);
  };

  const gesture = useMemo(() => {
    const settle = (to: number, velocity: number) => {
      'worklet';
      position.value = reduceMotion ? to : withSpring(to, { ...SETTLE, velocity });
      if (to === chosen.value) return;
      chosen.value = to;
      scheduleOnRN(commit, to);
    };
    const dim = (at: number, on: boolean) => {
      'worklet';
      const next = withTiming(on ? 1 : 0, { duration: on ? 80 : 160 });
      if (at === 0) dimBasic.value = next;
      else dimDefi.value = next;
    };
    // Brings the short pill up to a full-size touch target.
    const slop = { vertical: 6 };

    const tap = Gesture.Tap()
      .hitSlop(slop)
      // A long press that ends where it began still counts, as on a system control.
      .maxDuration(10_000)
      .onEnd((e, success) => {
        'worklet';
        if (success) settle(segmentAt(e.x, halfWidth.value), 0);
      })
      .withTestId('mode-switch-tap');

    const drag = Gesture.Pan()
      .hitSlop(slop)
      .activeOffsetX([-6, 6])
      // Every touch starts here, so this is where the press shows.
      .onBegin((e) => {
        'worklet';
        const at = segmentAt(e.x, halfWidth.value);
        if (at === chosen.value) pressed.value = withTiming(1, { duration: 90 });
        else dim(at, true);
      })
      // Once the finger slides, it is holding the thumb wherever it started.
      .onStart(() => {
        'worklet';
        dim(0, false);
        dim(1, false);
        pressed.value = withTiming(1, { duration: 90 });
      })
      .onUpdate((e) => {
        'worklet';
        const p = thumbAt(e.x, halfWidth.value);
        position.value = reduceMotion ? p : withSpring(p, FOLLOW);
      })
      .onEnd((e, success) => {
        'worklet';
        const width = halfWidth.value;
        const away = e.y < -CANCEL_DISTANCE || e.y > trackHeight.value + CANCEL_DISTANCE;
        if (!success || away || width <= 0) {
          settle(chosen.value, 0);
          return;
        }
        const velocity = e.velocityX / width;
        const landing = thumbAt(e.x, width) + velocity * FLICK;
        settle(landing >= 0.5 ? 1 : 0, velocity);
      })
      .onFinalize(() => {
        'worklet';
        pressed.value = withTiming(0, { duration: 160 });
        dim(0, false);
        dim(1, false);
      })
      .withTestId('mode-switch-drag');

    // Whichever is recognised first wins: a slide is a drag, a touch that
    // stays put is a tap.
    return Gesture.Race(drag, tap);
  }, [commit, reduceMotion, position, chosen, pressed, dimBasic, dimDefi, halfWidth, trackHeight]);

  const stretch = reduceMotion ? 0 : STRETCH;
  const thumbStyle = useAnimatedStyle(() => {
    const p = position.value;
    // 0 at rest on either half, 1 midway: the thumb is widest mid-slide.
    const travel = Math.max(0, 1 - Math.abs(2 * p - 1));
    const sink = 1 - (1 - PRESSED_SCALE) * pressed.value;
    return {
      width: halfWidth.value,
      transform: [
        { translateX: p * halfWidth.value },
        { scaleX: sink * (1 + stretch * travel * (1 - pressed.value)) },
        { scaleY: sink },
      ],
    };
  });
  const basicLabel = useAnimatedStyle(() => ({
    color: interpolateColor(position.value, [0, 1], [colors.accentText, colors.textMuted]),
    opacity: 1 - 0.5 * dimBasic.value,
  }));
  const defiLabel = useAnimatedStyle(() => ({
    color: interpolateColor(position.value, [0, 1], [colors.textMuted, colors.accentText]),
    opacity: 1 - 0.5 * dimDefi.value,
  }));
  const labelStyles = [basicLabel, defiLabel];

  return (
    <GestureDetector gesture={gesture}>
      <View style={[styles.track, style]} onLayout={onTrackLayout} testID="mode-switch">
        {half > 0 ? <Reanimated.View pointerEvents="none" style={[styles.thumb, thumbStyle]} /> : null}
        {OPTIONS.map((option, i) => (
          <View
            key={option.mode}
            onLayout={measure(option.mode)}
            accessible
            accessibilityRole="button"
            accessibilityState={{ selected: option.mode === mode }}
            accessibilityLabel={`${option.label} mode`}
            accessibilityHint={option.hint}
            accessibilityActions={ACTIVATE}
            onAccessibilityAction={(e: AccessibilityActionEvent) => {
              if (e.nativeEvent.actionName === 'activate') choose(option.mode);
            }}
            testID={`mode-switch-${option.mode}`}
            style={[styles.option, half > 0 && { minWidth: half }]}
          >
            <Reanimated.Text style={[styles.label, labelStyles[i]]}>{option.label}</Reanimated.Text>
          </View>
        ))}
      </View>
    </GestureDetector>
  );
}

/**
 * The switch floating over a scroll view, centred. It rests at `restY` in the
 * content and scrolls with it until it reaches the top of the screen, then
 * stays there while the page passes under it. Pulling down to refresh carries
 * it down with the content.
 *
 * It sits outside the scroll view, and the full-width row holding it lets
 * touches through, so a tap beside the pill still reaches the content under
 * it. A sticky header would swallow those taps.
 */
export function FloatingModeSwitch({
  scrollY,
  restY,
  onHeight,
}: {
  scrollY: Animated.Value;
  restY: number;
  onHeight?: (height: number) => void;
}) {
  const translateY = useMemo(() => {
    const travel = Math.max(1, restY - MODE_SWITCH_PIN_TOP);
    return scrollY.interpolate({
      inputRange: [0, travel],
      outputRange: [restY, restY - travel],
      extrapolateLeft: 'extend',
      extrapolateRight: 'clamp',
    });
  }, [scrollY, restY]);

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[floatStyles.row, { transform: [{ translateY }] }]}
      testID="mode-switch-float"
    >
      <ModeSwitch onLayout={onHeight ? (e) => onHeight(e.nativeEvent.layout.height) : undefined} />
    </Animated.View>
  );
}

const floatStyles = StyleSheet.create({
  // Drawn over the scroll view that follows it in the tree: first in the tree
  // so a screen reader reaches the switch before the page.
  row: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center', zIndex: 1 },
});

const createStyles = (colors: ThemeColors, isDark: boolean) =>
  StyleSheet.create({
    // A segmented track: a grey capsule holding a raised thumb. Opaque,
    // because the page scrolls under it.
    track: {
      flexDirection: 'row',
      alignSelf: 'center',
      padding: PAD,
      borderRadius: 999,
      borderWidth: BORDER,
      borderColor: colors.border,
      backgroundColor: isDark ? colors.surfaceRaised : '#EFEFF1',
      // Lifted like the tab bar, though less: it is a smaller thing.
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.12,
      shadowRadius: 12,
      elevation: 6,
    },
    // Filled and raised: it marks where you are without reading as a button
    // of its own. The gold stays on the word, as on the tab bar.
    thumb: {
      position: 'absolute',
      top: PAD,
      bottom: PAD,
      left: PAD,
      borderRadius: 999,
      backgroundColor: isDark ? '#3A3A3C' : '#FFFFFF',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: isDark ? 0 : 0.14,
      shadowRadius: 5,
      elevation: isDark ? 0 : 2,
    },
    option: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 16,
      paddingVertical: 6,
    },
    label: {
      fontFamily: fontFamily.bodySemiBold,
      fontSize: 13.5,
      color: colors.textMuted,
    },
  });
