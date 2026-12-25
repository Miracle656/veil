import { useEffect, useState } from 'react';

import { loadSoroswapLpPositions, type LpPosition } from '../../lib/soroswapLpPositions';
import { Coins, Row } from '../kit';

/** "1,234.5": at most four decimals. */
const amount = (text: string): string => {
  const [whole, rest = ''] = text.split('.');
  const kept = rest.slice(0, 4).replace(/0+$/, '');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${kept ? `.${kept}` : ''}`;
};

/**
 * What somebody has in Soroswap's pools, under their assets: it is their money, and
 * no other screen of the app shows it. Nothing for everybody who has none. It is
 * read once (the list is kept for an hour), and what cannot be read is not said.
 */
export function Shares({ address, hidden }: { address: string | null; hidden: boolean }) {
  const [found, setFound] = useState<{ of: string; positions: LpPosition[] } | null>(null);
  useEffect(() => {
    if (!address) return;
    let here = true;
    loadSoroswapLpPositions(address)
      .then((positions) => {
        if (here) setFound({ of: address, positions });
      })
      .catch(() => undefined);
    return () => {
      here = false;
    };
  }, [address]);
  if (!found || found.of !== address) return null;
  return found.positions.map(({ pairId, tokenA, tokenB, underlyingA, underlyingB, hasUnverifiedToken }) => (
    <Row
      key={pairId}
      left={hasUnverifiedToken ? undefined : <Coins codes={[tokenA, tokenB]} size={32} />}
      name={hidden ? 'In a Soroswap pool' : `${amount(underlyingA)} ${tokenA} + ${amount(underlyingB)} ${tokenB}`}
      detail={hasUnverifiedToken ? 'In a Soroswap pool. Veil has not verified both tokens' : hidden ? `${tokenA} and ${tokenB}` : 'In a Soroswap pool'}
      testID="soroswap-share"
    />
  ));
}
