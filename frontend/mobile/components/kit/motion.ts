import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Easing, ReduceMotion, withTiming, type WithTimingConfig } from 'react-native-reanimated';

/** Leaves fast, lands softly. Nothing in the app bounces. */
export const OUT = Easing.bezier(0.22, 1, 0.36, 1);
export const IN_OUT = Easing.inOut(Easing.cubic);

export const clamp = (x: number, from = 0, to = 1): number => {
  'worklet';
  return Math.min(to, Math.max(from, x));
};
/** How far `at` is on the way from `from` to `to`, 0 to 1. */
export const part = (at: number, from: number, to: number): number => {
  'worklet';
  return Math.min(1, Math.max(0, (at - from) / (to - from)));
};
export const mix = (from: number, to: number, k: number): number => {
  'worklet';
  return from + (to - from) * k;
};
/** The same curve as OUT, as a function of 0 to 1, for a clock that drives many parts. */
export const easeOut = (x: number): number => {
  'worklet';
  return 1 - Math.pow(1 - clamp(x), 3.4);
};
export const easeInOut = (x: number): number => {
  'worklet';
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
/** The way from Basic to DeFi. */
export const wave = (x: number): number => {
  'worklet';
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2.6) / 2;
};

/**
 * `to` in `duration`, or at once with reduced motion. The phone's setting is passed
 * in (`useReduceMotion`), because Reanimated reads it only when the app starts.
 */
export function go(to: number, duration: number, calm: boolean, easing: WithTimingConfig['easing'] = OUT, done?: (finished?: boolean) => void): number {
  'worklet';
  return withTiming(to, { duration: calm ? 0 : duration, easing, reduceMotion: ReduceMotion.Never }, done);
}

/** Whether the screen this is in is the one in front. */
export function useInFront(): boolean {
  const [front, setFront] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFront(true);
      return () => setFront(false);
    }, []),
  );
  return front;
}
