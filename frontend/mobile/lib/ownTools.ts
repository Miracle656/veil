/** Where the person's own money lies outside their wallet: the contracts of Yield and Perps, by address. */
import { PERPS_MARKETS, pairOf } from '../shared/lib/perpsMarkets';
import { BLEND_FIXED_V2, BLEND_FIXED_V21 } from '../shared/lib/yield/mainnet';
import { BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET } from '../shared/lib/yield/testnet';
import type { VeilNetworkName } from './network';

type Tool = { tool: 'Yield' | 'Perps'; place: string };
const lending = ({ id, name }: { id: string; name: string }): [string, Tool] => [id, { tool: 'Yield', place: name }];

export const OWN_TOOLS: Record<VeilNetworkName, ReadonlyMap<string, Tool>> = {
  testnet: new Map([
    ...[...BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET].map(lending),
    ...PERPS_MARKETS.map((market): [string, Tool] => [market.contract, { tool: 'Perps', place: pairOf(market) }]),
  ]),
  mainnet: new Map([BLEND_FIXED_V21, BLEND_FIXED_V2].map(lending)),
};

/** Whether what comes from this address was the person's own already. No contract is on both networks. */
export const isOwnTool = (address: string): boolean => Object.values(OWN_TOOLS).some((tools) => tools.has(address));
