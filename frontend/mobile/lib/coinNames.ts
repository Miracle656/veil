/**
 * What a coin is called. Anybody can make a coin and give it any code, so a coin is its code and
 * its issuer together: "native" for XLM, and "CODE:ISSUER" for every other. People read the code
 * alone, and the code of a coin that Veil knows is for that coin.
 */
import { EURC_TESTNET_ISSUER, getRegisteredAsset, verifiedAsset } from '../shared/lib/assets';
import type { VeilNetworkName } from './network';

export const UNKNOWN_COIN = 'Unknown token';

interface NamedCoin {
  /** What people read: "USDC". */
  asset: string;
  coin: string;
  /** Veil does not know who made it. */
  unknown?: boolean;
}

export function namedCoin(coin: string, network: VeilNetworkName): NamedCoin {
  if (coin === 'native') return { asset: 'XLM', coin };
  const [code = '', issuer] = coin.split(':');
  // Circle's test euros come to a deposit address, and no list has them.
  if (verifiedAsset(code, issuer, network) || (network === 'testnet' && code === 'EURC' && issuer === EURC_TESTNET_ISSUER)) return { asset: code, coin };
  return { asset: network === 'mainnet' && getRegisteredAsset(code) ? UNKNOWN_COIN : code, coin, unknown: true };
}
