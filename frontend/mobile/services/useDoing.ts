/** An action of a service in a screen: what it is doing, a way to start it, and to put its end away. */
import { useCallback, useEffect, useRef, useState } from 'react';

export type Working = { is: 'checking' } | { is: 'passkey' } | { is: 'sending' };

/** `busy` is true from the button to the end: offer nothing else then. */
export function useDoing<D extends { is: string }>() {
  const [doing, setDoing] = useState<D | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /** Give this to a service as `told`. */
  const told = useCallback((next: D) => {
    if (here.current) setDoing(next);
  }, []);
  const clear = useCallback(() => setDoing(null), []);
  const busy = doing !== null && (['checking', 'passkey', 'sending', 'asking', 'waiting'] as string[]).includes(doing.is);
  return { doing, busy, told, clear };
}
