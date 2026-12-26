import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from 'expo-router';

import { useNetwork } from '../../hooks/useNetwork';
import { NO_NAMES, type Names } from '../../lib/activityWords';
import { getFeePayerAddress } from '../../lib/activity';
import { knownDepositAddresses, subscribeDepositAddresses } from '../../lib/offramp';
import { getBillOrders } from '../../lib/billOrders';
import { getNairaOrders } from '../../lib/nairaOrders';
import type { KeptOrder } from '../../lib/nairaWords';
import { getWalletAddress } from '../../lib/walletStore';
import { noteArrivals } from '../../services/arrived';
import { keptDeposits } from '../../services/deposits';
import { knownLinks } from '../../services/moneyLink';

type Person = { name?: unknown; address?: unknown };

async function people(): Promise<Map<string, string>> {
  const saved: unknown = JSON.parse((await AsyncStorage.getItem('veil_contacts')) ?? '[]');
  const list = Array.isArray(saved) ? (saved as Person[]) : [];
  return new Map(list.flatMap(({ name, address }) => (typeof name === 'string' && name.trim() && typeof address === 'string' ? [[address, name.trim()] as const] : [])));
}

/** The orders in naira that this phone wrote down, by the payment of each. */
export async function ordersByPayment(): Promise<Map<string, KeptOrder>> {
  const [orders, bills] = await Promise.all([getNairaOrders(), getBillOrders()]);
  return new Map([...orders, ...bills].flatMap((one) => (one.txHash ? [[one.txHash, one] as const] : [])));
}

/** The names this phone knows, read again each time the screen comes to the front. One that cannot be read is only missing. */
export function useNames(): Names {
  const { networkName } = useNetwork();
  const [names, setNames] = useState<Names>(NO_NAMES);
  useFocusEffect(
    useCallback(() => {
      let here = true;
      void Promise.all([
        keptDeposits().catch(() => null),
        people().catch(() => NO_NAMES.people),
        getWalletAddress().catch(() => null),
        getFeePayerAddress(),
        knownDepositAddresses().catch(() => []),
        // Naira are bought and paid out with real money only.
        networkName === 'mainnet' ? ordersByPayment().catch(() => NO_NAMES.orders) : NO_NAMES.orders,
      ]).then(async ([deposits, known, wallet, account, cashedOut, orders]) => {
        if (!here) return;
        setNames({
          numbered: deposits?.network === networkName ? new Map(deposits.addresses.map(({ address }) => [address.id, address.name])) : new Map(),
          people: known,
          own: { wallet, account },
          cashedOutTo: new Set(cashedOut),
          orders,
          links: knownLinks(networkName, account),
        });
        // A purchase that arrived while nobody watched has no payment written down yet.
        if (networkName !== 'mainnet' || !account || !(await noteArrivals(account).catch(() => false))) return;
        const more = await ordersByPayment().catch(() => null);
        if (here && more) setNames((now) => ({ ...now, orders: more }));
      });
      return () => {
        here = false;
      };
    }, [networkName]),
  );
  // A cash-out names its payment at once, not at the next visit.
  useEffect(() => subscribeDepositAddresses((next) => setNames((now) => ({ ...now, cashedOutTo: new Set(next) }))), []);
  return names;
}
