import { useEffect } from 'react';

import { colourBarButtons } from '../../lib/nativeCover';
import { useRolesOf, type GroundName } from './ground';

/*
 * Android's three buttons stand on the lowest colour of the screen, so they have to be
 * dark on a light one. Several parts know a piece of it: the screen, the bar at the
 * bottom, a card that is out. The one that lies highest says it, and when it goes the
 * next one is right again.
 */

/** From the bottom of the pile to its top. */
export const LAYER = { app: 0, screen: 1, strips: 2, bar: 3, card: 4, people: 5, news: 6, cover: 7 } as const;

type Said = { layer: number; dark: boolean };
const pile: Said[] = [];
let shown: boolean | null = null;

function tell(): void {
  let top: Said | null = null;
  for (const said of pile) if (!top || said.layer >= top.layer) top = said;
  if (!top || top.dark === shown) return;
  shown = top.dark;
  // The ground is dark: the buttons are light.
  colourBarButtons(!top.dark);
}

/** `on` is the colour at the bottom edge of the phone. Null: this one has no say now. */
export function useLowest(on: GroundName | null, layer: number): void {
  const { dark } = useRolesOf(on ?? 'page');
  useEffect(() => {
    if (on === null) return;
    const said = { layer, dark };
    pile.push(said);
    tell();
    return () => {
      pile.splice(pile.indexOf(said), 1);
      tell();
    };
  }, [on, dark, layer]);
}
