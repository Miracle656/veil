import { useCallback, useEffect, useState } from 'react';

import { whenWords } from '../../lib/activityWords';
import { withRounding } from '../../lib/poolRounding';
import { loadSoroswapLpPositions, type LpPosition } from '../../lib/soroswapLpPositions';
import { readPool, type HomeNow } from '../../services/home';
import { formatUnits } from '../../services/money';
import { useRead } from '../../services/useRead';
import { takeOutOutcome } from '../../shared/lib/pools/amounts';
import { Coins, Row } from '../kit';

/** "1,234.5": at most four decimals. What is less than those can say keeps its digits. */
const amount = (text: string): string => {
  const [whole, rest = ''] = text.split('.');
  const kept = rest.slice(0, Number(text) < 0.0001 ? 7 : 4).replace(/0+$/, '');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${kept ? `.${kept}` : ''}`;
};

type Side = { code: string; amount: string };

/** What somebody has in one pool. `where` says whose pool it is. */
function InPool({ where, a, b, verified, hidden, testID }: { where: string; a: Side; b: Side; verified: boolean; hidden: boolean; testID: string }) {
  return (
    <Row
      left={verified ? <Coins codes={[a.code, b.code]} size={32} /> : undefined}
      name={hidden ? where : `${amount(a.amount)} ${a.code} + ${amount(b.amount)} ${b.code}`}
      detail={!verified ? `${where}. Veil has not verified both tokens` : hidden ? `${a.code} and ${b.code}` : where}
      testID={testID}
    />
  );
}

const STELLAR = 'In a Stellar pool';

/** One of Stellar's own pools. The account says how many shares there are, and the pool what they give back. */
function InStellarPool({ id, shares, hidden }: { id: string; shares: bigint; hidden: boolean }) {
  const pool = useRead(useCallback(() => readPool(id), [id]), { every: 60_000 });
  if (pool.is === 'reading') return null;
  if (pool.is === 'failed') return <Row name={STELLAR} detail="How much could not be read just now" testID="stellar-share" />;
  const { a, b } = pool.value;
  const back = withRounding(pool.value, takeOutOutcome(pool.value, shares));
  const side = ({ token }: typeof a, units: bigint): Side => ({ code: token.code, amount: formatUnits(units) });
  const where = pool.trouble && !hidden ? `${STELLAR}. Not updated since ${whenWords(pool.at / 1000, true)}` : STELLAR;
  return <InPool where={where} a={side(a, back.a)} b={side(b, back.b)} verified={a.token.verified && b.token.verified} hidden={hidden} testID="stellar-share" />;
}

/**
 * What somebody has in Stellar's own pools and in Soroswap's, under their assets: it
 * is their money, and it is not in the sum above. Nothing for everybody who has none.
 * Soroswap's are read once (the list is kept for an hour), and what cannot be read of
 * them is not said: whether there are any is then not known.
 */
export function Shares({ address, pooled, hidden }: { address: string | null; pooled: HomeNow['pooled']; hidden: boolean }) {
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
  return (
    <>
      {Object.entries(pooled).map(([id, shares]) => (
        <InStellarPool key={id} id={id} shares={shares} hidden={hidden} />
      ))}
      {found && found.of === address
        ? found.positions.map(({ pairId, tokenA, tokenB, underlyingA, underlyingB, hasUnverifiedToken }) => (
            <InPool
              key={pairId}
              where="In a Soroswap pool"
              a={{ code: tokenA, amount: underlyingA }}
              b={{ code: tokenB, amount: underlyingB }}
              verified={!hasUnverifiedToken}
              hidden={hidden}
              testID="soroswap-share"
            />
          ))
        : null}
    </>
  );
}
