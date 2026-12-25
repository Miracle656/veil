import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';

import { reachabilityConfig } from './reachability';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  enqueueOutboxAction,
  flushOutbox,
  hydrateOutbox,
  subscribeOutbox,
  type FlushSummary,
  type OutboxAction,
} from './outbox';

/**
 * Connectivity provider.
 *
 * Wraps the app so any screen can ask whether the device is online, and so a
 * loss of connectivity surfaces the dedicated offline screen instead of letting
 * network calls fail silently. When the device comes back online the offline
 * outbox is flushed automatically.
 */

export type ConnectivityValue = {
  /**
   * True until NetInfo reports no usable connection, and then false until it
   * reports one again. A check that is still running changes nothing.
   */
  isOnline: boolean;
  /** Raw NetInfo link state — null until the first update arrives. */
  isConnected: boolean | null;
  /**
   * Whether the connection actually reaches the internet. Null means NetInfo
   * has not determined it yet (common on first render and on iOS simulators).
   */
  isInternetReachable: boolean | null;
  /** NetInfo connection type, e.g. `wifi`, `cellular`, `none`. */
  connectionType: string;
  /** Actions waiting in the outbox for connectivity to return. */
  pendingActions: OutboxAction[];
  /** Queue an action to run once the device is back online. */
  enqueue: (type: string, payload: unknown) => Promise<OutboxAction>;
  /** Check the network now, e.g. from a "Try again" button, and wait for the answer. */
  refresh: () => Promise<boolean>;
  /** Run the outbox now. Resolves with what happened to each queued action. */
  flush: () => Promise<FlushSummary>;
};

const ConnectivityContext = createContext<ConnectivityValue | null>(null);

/**
 * What one report says: online, offline, or null while NetInfo is still finding
 * out. It goes back to null before every new check, also after a failed one.
 */
function readReport(
  state: Pick<NetInfoState, 'isConnected' | 'isInternetReachable'>,
): boolean | null {
  if (state.isConnected === false || state.isInternetReachable === false) return false;
  return state.isInternetReachable === true ? true : null;
}

/** How long "Try again" waits for the check to end before it says no. */
const RETRY_WAIT_MS = 8_000;

/** The first clear answer from NetInfo, or false when none comes in time. */
function clearAnswer(): Promise<boolean> {
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let done = false;
    const finish = (online: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(online);
    };
    const timer = setTimeout(() => finish(false), RETRY_WAIT_MS);
    unsubscribe = NetInfo.addEventListener((state) => {
      const online = readReport(state);
      if (online !== null) finish(online);
    });
    // The listener can answer before it has been handed back.
    if (done) unsubscribe();
  });
}

/**
 * Reachability is checked against Horizon rather than left to the platform: the
 * OS's own validation pings Google and fails on some phones and networks while
 * the internet works. See lib/reachability.ts for why the check is a GET that
 * accepts any HTTP status.
 */
NetInfo.configure(reachabilityConfig);

export function ConnectivityProvider({ children }: { children: ReactNode }) {
  const [isConnected, setIsConnected] = useState<boolean | null>(null);
  const [isInternetReachable, setIsInternetReachable] = useState<boolean | null>(null);
  const [connectionType, setConnectionType] = useState<string>('unknown');
  const [pendingActions, setPendingActions] = useState<OutboxAction[]>([]);

  const wasOnlineRef = useRef(true);

  const [isOnline, setIsOnline] = useState(true);

  const applyState = useCallback((state: NetInfoState) => {
    setIsConnected(state.isConnected);
    setIsInternetReachable(state.isInternetReachable);
    setConnectionType(state.type);
    const online = readReport(state);
    if (online !== null) setIsOnline(online);
  }, []);

  useEffect(() => {
    void hydrateOutbox();
    return subscribeOutbox(setPendingActions);
  }, []);

  useEffect(() => {
    // `addEventListener` fires once with the current state on subscribe, so no
    // separate initial fetch is needed.
    return NetInfo.addEventListener(applyState);
  }, [applyState]);

  useEffect(() => {
    const wasOnline = wasOnlineRef.current;
    wasOnlineRef.current = isOnline;
    if (isOnline && !wasOnline) {
      flushOutbox().catch((error) => {
        console.warn('[connectivity] outbox flush failed', error);
      });
    }
  }, [isOnline]);

  const refresh = useCallback(async () => {
    const state = await NetInfo.refresh();
    applyState(state);
    return readReport(state) ?? clearAnswer();
  }, [applyState]);

  const value = useMemo<ConnectivityValue>(
    () => ({
      isOnline,
      isConnected,
      isInternetReachable,
      connectionType,
      pendingActions,
      enqueue: enqueueOutboxAction,
      refresh,
      flush: flushOutbox,
    }),
    [connectionType, isConnected, isInternetReachable, isOnline, pendingActions, refresh]
  );

  return <ConnectivityContext.Provider value={value}>{children}</ConnectivityContext.Provider>;
}

export function useConnectivity(): ConnectivityValue {
  const value = useContext(ConnectivityContext);
  if (!value) {
    throw new Error('useConnectivity must be used inside a <ConnectivityProvider>.');
  }
  return value;
}
