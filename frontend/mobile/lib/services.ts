/**
 * The Services page: what can be done on the network that is chosen, and nothing else.
 * A service that does not work there is not named: offering it and failing after
 * somebody typed their bank details is worse than not offering it.
 */
import type { VeilNetworkName } from './network';

export type ServiceId = 'swap' | 'link' | 'name' | 'airtime' | 'buy' | 'cash-out';

export interface Service {
  id: ServiceId;
  name: string;
  about: string;
  /** The screen it opens. Every service has one. */
  route: string;
  /** Paid or priced in naira: they stand together. */
  naira?: boolean;
  /** Real money only. */
  mainnetOnly?: boolean;
  /** It also needs the server that places naira orders. Airtime does not: it is paid from this wallet. */
  needsServer?: boolean;
}

export const SERVICES: readonly Service[] = [
  { id: 'swap', name: 'Swap', about: 'XLM to dollars, and back', route: '/swap' },
  { id: 'link', name: 'Money link', about: 'Send to someone with no wallet yet', route: '/send?mode=link' },
  { id: 'name', name: 'Veil name', about: 'Be paid by name. Costs USDC, by the year', route: '/names', mainnetOnly: true },
  { id: 'airtime', name: 'Airtime', about: 'For any Nigerian number', route: '/airtime', naira: true, mainnetOnly: true },
  { id: 'buy', name: 'Buy with naira', about: 'Pay by bank transfer, get XLM', route: '/buy-ngn', naira: true, mainnetOnly: true, needsServer: true },
  { id: 'cash-out', name: 'Cash out', about: 'Dollars to any Nigerian bank', route: '/cash-out', naira: true, mainnetOnly: true, needsServer: true },
];

/** What works now. `serverReady`: the server for naira orders has answered. */
export const servicesOn = (network: VeilNetworkName, serverReady: boolean): Service[] =>
  SERVICES.filter(({ mainnetOnly, needsServer }) => (network === 'mainnet' || !mainnetOnly) && (serverReady || !needsServer));
