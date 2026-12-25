import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useReduceMotionState } from '../hooks/useReduceMotion';
import { BRAND_NAME, SPLASH_BACKGROUND, SPLASH_MARK_BOX } from '../lib/brandSplash';
import { gold } from '../theme/grounds';
import { easeInOut, mix, part } from './kit/motion';
import { Mark } from './kit/Icon';
import { useMeasures } from './kit/useMeasures';
import { HOLD_MS, noteOpeningScreen, PATIENCE_MS, rise, RISE_MS, useStart } from './start/clocks';
import { CORNER_MARK, cornerMarkTop } from './start/TopRow';

/**
 * The opening. The mark stands where Android has drawn it, until there is a first
 * screen underneath; then it goes to its corner while the silver card of that screen
 * comes up from below. 840 ms, one clock (components/start/clocks.ts), and it takes
 * nothing with it: the app has been starting underneath all along.
 *
 * Mount it once, above the rest of the app. It removes itself, whatever happens.
 */
export function BrandSplash({ onDone }: { onDone?: () => void }) {
  const [step, setStep] = useState<'standing' | 'going' | 'gone'>(() => {
    rise.value = 0;
    return 'standing';
  });
  const { drawn } = useStart();
  const { reduceMotion: calm, resolved } = useReduceMotionState();
  const { width, height, top } = useMeasures();
  const [held, setHeld] = useState(false);
  const [late, setLate] = useState(false);
  const finished = useRef(false);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    rise.value = RISE_MS;
    setStep('gone');
    noteOpeningScreen(false);
    onDone?.();
  }, [onDone]);

  useEffect(() => {
    noteOpeningScreen(true);
    const hold = setTimeout(() => setHeld(true), HOLD_MS);
    const patience = setTimeout(() => setLate(true), PATIENCE_MS);
    return () => {
      finished.current = true;
      rise.value = RISE_MS;
      noteOpeningScreen(false);
      clearTimeout(hold);
      clearTimeout(patience);
    };
  }, []);

  const go = late || (held && resolved && drawn > 0);
  useEffect(() => {
    if (!go) return;
    if (calm || late) {
      finish();
      return;
    }
    setStep('going');
    rise.value = withTiming(RISE_MS, { duration: RISE_MS, easing: Easing.linear, reduceMotion: ReduceMotion.Never }, () => {
      'worklet';
      scheduleOnRN(finish);
    });
    // Whatever the animation does, the screen comes down.
    const failsafe = setTimeout(finish, RISE_MS + 400);
    return () => clearTimeout(failsafe);
  }, [go, calm, late, finish]);

  const ground = useAnimatedStyle(() => ({ opacity: 1 - part(rise.value, 0, 240) }));
  const corner = cornerMarkTop(top) + CORNER_MARK / 2;
  const mark = useAnimatedStyle(() => {
    const k = easeInOut(part(rise.value, 0, 460));
    const size = mix(SPLASH_MARK_BOX, CORNER_MARK, k);
    return {
      // The screen below shows its own mark from here on.
      opacity: k < 1 ? 1 : 0,
      transform: [
        { translateX: mix(width / 2, 16 + CORNER_MARK / 2, k) - SPLASH_MARK_BOX / 2 },
        { translateY: mix(height / 2, corner, k) - SPLASH_MARK_BOX / 2 },
        { scale: size / SPLASH_MARK_BOX },
      ],
    };
  });

  if (step === 'gone') return null;
  return (
    <View
      testID="brand-splash"
      pointerEvents={step === 'standing' ? 'auto' : 'none'}
      accessible
      accessibilityRole="image"
      accessibilityLabel={BRAND_NAME}
      style={[StyleSheet.absoluteFill, styles.above]}
    >
      {/* The ground is dark whatever the theme, so the clock above it is light. */}
      {step === 'standing' ? <StatusBar style="light" /> : null}
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: SPLASH_BACKGROUND }, ground]} testID="splash-ground" />
      <Animated.View style={[styles.mark, mark]} testID="splash-mark">
        <Mark size={SPLASH_MARK_BOX} color={gold} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Above every screen, sheet and banner in the app.
  above: { zIndex: 9999, elevation: 9999 },
  mark: { position: 'absolute', left: 0, top: 0, width: SPLASH_MARK_BOX, height: SPLASH_MARK_BOX },
});
