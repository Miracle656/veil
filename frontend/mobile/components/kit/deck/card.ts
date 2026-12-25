import { createContext, useContext, useEffect } from 'react';
import type { SharedValue } from 'react-native-reanimated';
import type { GestureType } from 'react-native-gesture-handler';

import type { GroundName } from '../ground';

/** What a screen knows when it is a card of a deck. */
export type DeckCard = {
  id: string;
  /** The colour of the card. */
  on: GroundName;
  /** 0 in the deck, 1 open. The finger, the clock and Android's back all write it. */
  k: SharedValue<number>;
  /** True from the moment the card has arrived until it is back in the deck. Start reading then. */
  open: boolean;
  /** Lets the card fall back into the deck. */
  close: () => void;
  /** Pulls the card down by its head. */
  pull: GestureType | null;
  /** The colour behind the head, when it is not the colour of the card. */
  setHead: (on: GroundName) => void;
  hold: (busy: boolean) => void;
};

export const DeckCardContext = createContext<DeckCard | null>(null);

/** Null on a screen that is not a card. */
export const useDeckCard = (): DeckCard | null => useContext(DeckCardContext);

/**
 * True once a card has arrived; always true on a screen of its own. Give it to
 * `useRead`: `useRead(useOpened() ? readYield : null)`.
 */
export const useOpened = (): boolean => useDeckCard()?.open ?? true;

/** While `busy`, the screen stays alive when its card is put back, so the end of what it does is still there. */
export function useStay(busy: boolean): void {
  const hold = useDeckCard()?.hold;
  useEffect(() => {
    if (!hold || !busy) return;
    hold(true);
    return () => hold(false);
  }, [hold, busy]);
}
