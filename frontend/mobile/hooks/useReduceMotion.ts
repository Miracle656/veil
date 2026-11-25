import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export type ReduceMotionState = {
  reduceMotion: boolean;
  /** True once the initial `isReduceMotionEnabled()` read has settled. */
  resolved: boolean;
};

/**
 * Subscribe to the OS "Reduce Motion" accessibility setting, exposing whether
 * the initial async check has settled so one-shot animations can wait before
 * starting.
 */
export function useReduceMotionState(): ReduceMotionState {
  const [state, setState] = useState<ReduceMotionState>({
    reduceMotion: false,
    resolved: typeof AccessibilityInfo?.isReduceMotionEnabled !== 'function',
  });

  useEffect(() => {
    let active = true;

    if (typeof AccessibilityInfo?.isReduceMotionEnabled === 'function') {
      Promise.resolve(AccessibilityInfo.isReduceMotionEnabled())
        .then((enabled) => {
          if (active) setState({ reduceMotion: Boolean(enabled), resolved: true });
        })
        .catch(() => {
          if (active) setState((prev) => ({ ...prev, resolved: true }));
        });
    }

    let subscription: { remove?: () => void } | undefined;
    if (typeof AccessibilityInfo?.addEventListener === 'function') {
      try {
        subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
          if (active) setState({ reduceMotion: Boolean(enabled), resolved: true });
        });
      } catch {
        // Web or stubbed runtimes may not implement reduceMotionChanged.
      }
    }

    return () => {
      active = false;
      try {
        subscription?.remove?.();
      } catch {
        // Ignore cleanup errors on unsupported platforms.
      }
    };
  }, []);

  return state;
}

/**
 * Subscribe to the OS "Reduce Motion" accessibility setting.
 *
 * Defaults to `false` until the initial async check resolves, then tracks
 * `reduceMotionChanged` events until unmount. Safe on web and in environments
 * where `AccessibilityInfo` methods are absent or unimplemented.
 */
export function useReduceMotion(): boolean {
  return useReduceMotionState().reduceMotion;
}
