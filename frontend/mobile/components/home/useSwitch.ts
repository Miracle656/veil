import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import { cancelAnimation, Easing, ReduceMotion, useAnimatedReaction, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { useWalletMode } from '../../hooks/useWalletMode';
import { getWalletMode, setWalletMode, type WalletMode } from '../../lib/walletMode';
import { clamp, tick, useInFront } from '../kit';
import { amount, barColours, DECIDES, homeBar, rising, T_BASIC, T_DEFI, timeAt } from './paint';

/** From one thumb to the other. */
const THUMB = 70;

/**
 * The switch between Basic and DeFi, as one clock that runs, is dragged, and stands.
 * The mode itself is a setting (lib/walletMode.ts): it changes when a finger has
 * decided or something was pressed, and whoever else changes it moves the clock too.
 */
export function useSwitch({ onStart }: { onStart: () => void }) {
  const { mode, setMode } = useWalletMode();
  const calm = useReduceMotion();
  const front = useInFront();
  /** Where the clock runs to: 1 DeFi, 0 Basic. */
  const defi = useSharedValue(mode === 'defi' ? 1 : 0);
  const clock = useSharedValue(mode === 'defi' ? T_DEFI : T_BASIC);
  const moving = useSharedValue(false);

  /** Where the clock goes; and the mode as it was last seen from outside. */
  const wanted = useRef(mode);
  const seen = useRef(mode);
  /**
   * The setting changes when the yellow has arrived, not while it moves: everything on
   * Home is drawn again then, and the tools begin to be read.
   */
  const landed = useCallback(() => setMode(wanted.current), [setMode]);
  useEffect(
    () => () => {
      // Left half way: what was decided still counts.
      if (getWalletMode() !== wanted.current) void setWalletMode(wanted.current);
    },
    [],
  );

  /** The clock goes on from where the thumb is, to the end of the way to `to`. */
  const run = useCallback(
    (to: number, atOnce: boolean) => {
      'worklet';
      cancelAnimation(clock);
      const whole = to ? T_DEFI : T_BASIC;
      const from = defi.value === to ? clock.value : timeAt(to ? amount(clock.value, defi.value) : 1 - amount(clock.value, defi.value), to);
      defi.value = to;
      if (atOnce) {
        clock.value = whole;
        moving.value = false;
        return;
      }
      clock.value = from;
      moving.value = true;
      clock.value = withTiming(whole, { duration: Math.max(1, whole - from), easing: Easing.linear, reduceMotion: ReduceMotion.Never }, (finished) => {
        'worklet';
        if (!finished) return;
        moving.value = false;
        scheduleOnRN(landed);
      });
    },
    [clock, defi, moving, landed],
  );
  const began = useRef(onStart);
  useEffect(() => {
    began.current = onStart;
  });
  /** What was decided, and a word of it. The clock is moved by whoever decided. */
  const decide = useCallback((next: WalletMode) => {
    wanted.current = next;
    AccessibilityInfo.announceForAccessibility?.(next === 'defi' ? 'DeFi. Five cards.' : 'Basic.');
  }, []);
  const change = useCallback(
    (next: WalletMode, atOnce = false) => {
      decide(next);
      began.current();
      scheduleOnUI(run, next === 'defi' ? 1 : 0, calm || atOnce);
      if (calm || atOnce) landed();
    },
    [run, calm, decide, landed],
  );
  // Somebody else changed it: "What's new", or the setting that was read after the first frame.
  useEffect(() => {
    if (seen.current === mode) return;
    seen.current = mode;
    if (wanted.current === mode) return;
    wanted.current = mode;
    began.current();
    scheduleOnUI(run, mode === 'defi' ? 1 : 0, calm || !front);
  }, [mode, run, calm, front]);

  /**
   * A press on the pill that comes from TalkBack. A finger is heard on the UI thread
   * (`touch`), so the yellow rises at once, also while the app is reading. While it
   * runs, the first press only brings it to its end.
   */
  const tapped = useRef(0);
  const press = useCallback(
    (next: WalletMode) => {
      if (Date.now() - tapped.current < 500) return;
      const now = wanted.current;
      if (moving.value) {
        scheduleOnUI(run, now === 'defi' ? 1 : 0, true);
        landed();
        if (next === now) return;
      }
      if (next !== now) change(next);
    },
    [moving, run, change, landed],
  );

  const mine = useSharedValue(false);
  const begins = useCallback(() => began.current(), []);
  const touch = useMemo(() => {
    const decided = (to: number) => {
      tick();
      began.current();
      decide(to ? 'defi' : 'basic');
      if (calm) landed();
    };
    /** Not far enough: back to where it came from, the way it came. */
    const letGo = () => {
      'worklet';
      const from = 1 - defi.value;
      if (calm) return run(from, true);
      moving.value = true;
      clock.value = withTiming(0, { duration: 60 + clock.value * 0.7, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.Never }, (finished) => {
        'worklet';
        if (!finished) return;
        // The start of one way is the end of the other.
        defi.value = from;
        clock.value = from ? T_DEFI : T_BASIC;
        moving.value = false;
      });
    };
    const drag = Gesture.Pan()
      .activeOffsetX([-6, 6])
      .failOffsetY([-14, 14])
      .onStart(() => {
        'worklet';
        mine.value = !moving.value;
        if (!mine.value) return;
        moving.value = true;
        defi.value = 1 - defi.value;
        clock.value = 0;
        scheduleOnRN(begins);
      })
      .onUpdate((e) => {
        'worklet';
        if (mine.value) clock.value = timeAt(clamp(((defi.value ? 1 : -1) * e.translationX) / THUMB), defi.value);
      })
      .onEnd((e) => {
        'worklet';
        if (!mine.value) return;
        mine.value = false;
        const way = defi.value ? 1 : -1;
        const k = clamp((way * e.translationX) / THUMB);
        const quick = way * e.velocityX > 500 && k > 0.1;
        if (k > DECIDES || quick) {
          run(defi.value, calm);
          scheduleOnRN(decided, defi.value);
        } else letGo();
      })
      .onFinalize(() => {
        'worklet';
        if (!mine.value) return;
        mine.value = false;
        letGo();
      })
      .withTestId('mode-drag');
    const noteTap = () => {
      tapped.current = Date.now();
    };
    const tap = Gesture.Tap()
      .maxDuration(10_000)
      .maxDistance(8)
      .onEnd((e, ok) => {
        'worklet';
        if (!ok) return;
        scheduleOnRN(noteTap);
        const to = e.x < THUMB + 4 ? 0 : 1;
        if (moving.value) {
          run(defi.value, true);
          scheduleOnRN(landed);
        }
        if (to === defi.value) return;
        run(to, calm);
        scheduleOnRN(decided, to);
      })
      .withTestId('mode-tap');
    return Gesture.Race(drag, tap);
  }, [calm, decide, landed, begins, run, clock, defi, moving, mine]);

  /** Where the thumb is, for the pill. */
  const at = useDerivedValue(() => amount(clock.value, defi.value));
  /** Since when the cards come up, for the deck. */
  const cards = useDerivedValue(() => rising(clock.value, defi.value));
  /** 0 in the deck, 1 with a card out. */
  const k = useSharedValue(0);
  // The bar at the bottom is drawn outside of Home. It hears only the Home that is in front.
  useAnimatedReaction(
    () => ({ k: k.value, ...barColours(clock.value, defi.value) }),
    (now) => {
      if (!front) return;
      homeBar.k.value = now.k;
      homeBar.gold.value = now.gold;
      homeBar.ink.value = now.ink;
    },
    [front],
  );
  return { k, mode, clock, defi, at, cards, press, change, touch };
}
