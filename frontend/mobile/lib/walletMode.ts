/**
 * Basic or DeFi: which parts of the wallet are on show.
 *
 * Basic is the wallet as it has always been. DeFi adds the screens for
 * trading, investing and moving money across chains, which most people do not
 * need and should not have to scroll past. Basic hides nothing that holds
 * money: it only decides whether the home screen shows the DeFi panel.
 *
 * Held the same way as the theme (`lib/theme.ts`): module state with
 * listeners, read once from storage, so `useWalletMode()` works anywhere with
 * nothing to wrap the tree in. The storage key is the web wallet's
 * (`frontend/wallet/lib/walletMode.ts`), so both clients name the choice the
 * same way.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

export type WalletMode = 'basic' | 'defi';

/** AsyncStorage key holding the choice. The web wallet uses the same key. */
export const WALLET_MODE_STORAGE_KEY = 'veil_wallet_mode';

/** Everyone starts in Basic: DeFi is something a person opts into. */
export const DEFAULT_WALLET_MODE: WalletMode = 'basic';

/** Narrow an arbitrary value to a known mode. */
export function isWalletMode(value: unknown): value is WalletMode {
  return value === 'basic' || value === 'defi';
}

let activeMode: WalletMode = DEFAULT_WALLET_MODE;
let hydrated = false;
// Set by the first `setWalletMode`. A tap that lands before the stored value
// has been read is the newer answer, so the read must not undo it.
let chosenThisSession = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * Subscribe to mode changes.
 *
 * @returns An unsubscribe function.
 */
export function subscribeToWalletMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The mode in effect. Cheap enough to call in a render. */
export function getWalletMode(): WalletMode {
  return activeMode;
}

/** Whether the stored choice has been read yet. */
export function isWalletModeHydrated(): boolean {
  return hydrated;
}

let hydration: Promise<WalletMode> | null = null;

/**
 * Load the stored choice. Idempotent: repeated calls share one read.
 *
 * Anything unreadable or unrecognised leaves Basic in place rather than
 * raising, because the worst it can cost is someone seeing fewer screens than
 * they picked, and the switch is one tap away.
 */
export function hydrateWalletMode(): Promise<WalletMode> {
  hydration ??= AsyncStorage.getItem(WALLET_MODE_STORAGE_KEY)
    .catch(() => null)
    .then((stored) => {
      hydrated = true;
      if (!chosenThisSession && isWalletMode(stored) && stored !== activeMode) {
        activeMode = stored;
      }
      // Notify even when nothing moved: a component that rendered before the
      // read needs to know the choice has settled.
      notify();
      return activeMode;
    });
  return hydration;
}

// Start reading at import, so the stored choice is usually in place before the
// home screen paints and the DeFi panel does not pop in a beat late.
void hydrateWalletMode();

/**
 * Switch mode and remember it.
 *
 * Applied at once and stored in the background. A failed write is swallowed:
 * the switch has already moved on screen, and losing the choice at the next
 * launch is a smaller harm than an error over a tap.
 */
export async function setWalletMode(mode: WalletMode): Promise<void> {
  if (!isWalletMode(mode)) throw new Error(`Unknown wallet mode: ${String(mode)}`);

  chosenThisSession = true;
  if (mode !== activeMode) {
    activeMode = mode;
    notify();
  }
  hydrated = true;

  try {
    await AsyncStorage.setItem(WALLET_MODE_STORAGE_KEY, mode);
  } catch {
    // See above: kept on screen for this session, forgotten at the next launch.
  }
}
