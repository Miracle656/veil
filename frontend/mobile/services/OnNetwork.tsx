/**
 * Mounts a DeFi screen for the network the app is on, once that is known, and mounts
 * it anew when the network changes: the website loads the page again there. So no
 * figure of one network stays on a screen of the other.
 */
import { Fragment, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

import { getNetworkName, learnNetwork, networkIsKnown, subscribeToNetwork, type VeilNetworkName } from '../lib/network';

export function OnNetwork({ children, waiting = null }: { children: (network: VeilNetworkName) => ReactNode; waiting?: ReactNode }) {
  const name = useSyncExternalStore(subscribeToNetwork, getNetworkName, getNetworkName);
  const [known, setKnown] = useState(networkIsKnown);
  useEffect(() => {
    if (known) return;
    let here = true;
    void learnNetwork().then(() => {
      if (here) setKnown(networkIsKnown());
    });
    return () => {
      here = false;
    };
  }, [known]);
  return known ? <Fragment key={name}>{children(name)}</Fragment> : waiting;
}
