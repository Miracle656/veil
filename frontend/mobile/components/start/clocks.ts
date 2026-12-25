import { useEffect, useSyncExternalStore } from 'react';
import { usePathname } from 'expo-router';
import { makeMutable, useAnimatedStyle } from 'react-native-reanimated';

import { easeOut, part } from '../kit/motion';

/*
 * The two clocks of the start, and what has to be known before each may run.
 *
 * `rise`: the opening. The mark goes to its corner while the silver card comes up.
 * `uncover`: the lock is open. The cover goes up off the silver card.
 *
 * Both count milliseconds and stand at their end when nothing moves, so a screen can
 * read them at any time.
 */

/** The mark stands still this long, over the picture Android has drawn. */
export const HOLD_MS = 180;
export const RISE_MS = 660;
export const UNCOVER_MS = 420;
/** Nothing at the start may keep somebody waiting longer than this for the first screen. */
export const PATIENCE_MS = 4000;

export const rise = makeMutable(RISE_MS);
export const uncover = makeMutable(UNCOVER_MS);

type Start = {
  /** The opening screen lies over the app. */
  opening: boolean;
  /** Goes up each time a screen has been drawn that is worth looking at. */
  drawn: number;
};
let start: Start = { opening: false, drawn: 0 };
const listeners = new Set<() => void>();
const set = (next: Partial<Start>) => {
  start = { ...start, ...next };
  for (const listener of listeners) listener();
};
const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => start;

export const useStart = (): Start => useSyncExternalStore(listen, read, read);
export const noteOpeningScreen = (up: boolean) => {
  if (start.opening !== up) set({ opening: up });
};
/** The first screen under the opening, or the screen under the cover, is on the glass. */
export const noteDrawn = () => set({ drawn: start.drawn + 1 });
export const drawnSoFar = () => start.drawn;

/** Runs `then` two frames from now: what was laid out in this one is on the glass by then. */
export function afterDrawing(then: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(then);
  });
  return () => cancelAnimationFrame(frame);
}

/** Waits for a screen of the app that is neither the entry nor the lock. Mount it beside the navigator. */
export function ScreenDrawn() {
  const pathname = usePathname();
  useEffect(() => {
    if (pathname === '/' || pathname === '/lock') return;
    return afterDrawing(noteDrawn);
  }, [pathname]);
  return null;
}

/**
 * For Home: what lies below the silver card comes in when the app opens (36 lower)
 * and when the lock is taken off (48 lower), and stands the rest of the time.
 */
export function useComingIn() {
  return useAnimatedStyle(() => {
    const opening = easeOut(part(rise.value, 280, RISE_MS));
    const uncovering = easeOut(part(uncover.value, 80, UNCOVER_MS));
    return { opacity: Math.min(opening, uncovering), transform: [{ translateY: 36 * (1 - opening) + 48 * (1 - uncovering) }] };
  });
}
