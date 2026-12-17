import { useCallback, useSyncExternalStore } from 'react';

import {
  getWalletMode,
  isWalletModeHydrated,
  setWalletMode,
  subscribeToWalletMode,
  type WalletMode,
} from '../lib/walletMode';

export type UseWalletMode = {
  /** 'basic' or 'defi'. */
  mode: WalletMode;
  /** Convenience for the common branch. */
  isDefi: boolean;
  /** Whether the stored choice has been read yet. */
  isHydrated: boolean;
  /** Switch mode and remember it. */
  setMode: (mode: WalletMode) => void;
};

/**
 * Subscribe a component to the Basic / DeFi choice.
 *
 * Snapshots are strings and booleans, which compare by value, so a component
 * re-renders only when the mode actually changes. No provider is needed,
 * matching `useTheme`.
 */
export function useWalletMode(): UseWalletMode {
  const mode = useSyncExternalStore(subscribeToWalletMode, getWalletMode, getWalletMode);
  const isHydrated = useSyncExternalStore(
    subscribeToWalletMode,
    isWalletModeHydrated,
    isWalletModeHydrated,
  );
  const setMode = useCallback((next: WalletMode) => {
    void setWalletMode(next);
  }, []);

  return { mode, isDefi: mode === 'defi', isHydrated, setMode };
}
