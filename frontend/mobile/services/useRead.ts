/**
 * Something a screen reads: once when it opens, again every `every` milliseconds
 * while the app is in front, and whenever `again` is called. What was read before
 * stays while it is read again or when that fails, with the time it is from.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { getNetworkName, subscribeToNetwork } from '../lib/network';
import { forgetReads, recall, remember } from './lastRead';
import { NetworkMoved } from './read';
import { say } from './say';

export type Read<T> =
  /** Nothing has been read yet. */
  | { is: 'reading' }
  /** `trouble`: the last try failed, in a sentence, and `value` is from `at`, in Unix milliseconds. */
  | { is: 'ready'; value: T; at: number; trouble: string | null }
  /** Nothing could be read, and why. */
  | { is: 'failed'; message: string };

export { forgetReads };

/**
 * `read` is asked again when it changes: keep it steady with useCallback. Null reads nothing.
 * `last`: the same function, for a card that is opened again, or a name when the function
 * depends on what is chosen. What was read under it a moment ago stands there, with its
 * time, until it is read anew (services/lastRead.ts).
 */
export function useRead<T>(
  read: ((stop: AbortSignal) => Promise<T>) | null,
  { every, pause = false, last }: { every?: number; pause?: boolean; last?: ((stop: AbortSignal) => Promise<T>) | string } = {},
): Read<T> & { again: () => void } {
  const before = useMemo(() => (last ? recall<T>(last) : null), [last]);
  const [state, setState] = useState<{ of: typeof read; now: Read<T> }>({ of: read, now: { is: 'reading' } });
  const [asked, setAsked] = useState(0);
  const [network, setNetwork] = useState(getNetworkName);
  useEffect(() => subscribeToNetwork(() => setNetwork(getNetworkName())), []);
  const readOn = useRef(network);

  useEffect(() => {
    // What was read of the other network is not shown for a moment longer.
    if (readOn.current !== network) setState({ of: read, now: { is: 'reading' } });
    readOn.current = network;
    if (!read || pause) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let looking = false;
    const look = async () => {
      if (looking || stop.signal.aborted) return;
      looking = true;
      clearTimeout(timer);
      try {
        const value = await read(stop.signal);
        if (!stop.signal.aborted) {
          setState({ of: read, now: { is: 'ready', value, at: Date.now(), trouble: null } });
          if (last) remember(last, value);
        }
      } catch (error) {
        if (!stop.signal.aborted && !(error instanceof NetworkMoved)) {
          const message = say(error);
          setState(({ of, now }) => ({ of: read, now: of === read && now.is === 'ready' ? { ...now, trouble: message } : before && before.network === getNetworkName() ? { is: 'ready', value: before.value, at: before.at, trouble: message } : { is: 'failed', message } }));
        }
      }
      looking = false;
      if (every && !stop.signal.aborted && AppState.currentState !== 'background') timer = setTimeout(() => void look(), every);
    };
    void look();
    const front = every ? AppState.addEventListener('change', (to) => { if (to === 'active') void look(); }) : null;
    return () => {
      stop.abort();
      clearTimeout(timer);
      front?.remove();
    };
  }, [read, every, pause, asked, network, last, before]);

  const again = useCallback(() => {
    // Where nothing could be read, the press is seen at once: it reads.
    setState((state) => (state.now.is === 'failed' ? { ...state, now: { is: 'reading' } } : state));
    setAsked((times) => times + 1);
  }, []);
  const now: Read<T> = state.of === read ? state.now : { is: 'reading' };
  if (now.is === 'reading' && before && before.network === network) return { is: 'ready', value: before.value, at: before.at, trouble: null, again };
  return { ...now, again };
}
