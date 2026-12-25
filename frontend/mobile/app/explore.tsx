/**
 * What one can buy: the coins Veil knows, by issuer, with what each is worth now. A price
 * that nobody could tell is left out, never guessed. Shares of companies are not here,
 * because Veil's list has none.
 */
import { useCallback } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Rows } from '../components/home/Rows';
import { Coin, Head, Row, Screen, Trouble, useGround, Words } from '../components/kit';
import { Go, Group, Text } from '../components/settings/parts';
import { useCurrency } from '../hooks/useCurrency';
import { useNetwork } from '../hooks/useNetwork';
import { ASSET_REGISTRY } from '../lib/assets';
import { fetchPrice } from '../lib/fetchPrice';
import { useRead } from '../services/useRead';

export default function BuyableScreen() {
  const router = useRouter();
  const page = useGround();
  const { networkName } = useNetwork();
  const { format } = useCurrency();
  const read = useCallback(async () => {
    const coins = Object.values(ASSET_REGISTRY).filter((coin) => coin.kind === 'native' || coin.network === networkName || coin.network === undefined);
    return Promise.all(coins.map(async ({ code, name, issuer, issuerName, kind }) => ({ code, name, from: kind === 'native' ? null : issuerName, price: await fetchPrice(code, issuer || null).catch(() => null) })));
  }, [networkName]);
  const prices = useRead(read);
  const known = prices.is === 'ready' && prices.value.some(({ price }) => price !== null);
  return (
    <Screen testID="explore-screen" head={<Head title="Prices" />} refresh={<RefreshControl refreshing={false} onRefresh={prices.again} colors={[page.onButton]} progressBackgroundColor={page.button} tintColor={page.text} />}>
      <View style={styles.page}>
        <Text>The coins Veil knows, each from its own issuer. Somebody else’s coin with the same letters is not on this list.</Text>
        {prices.is === 'reading' ? (
          <Rows count={5} />
        ) : prices.is === 'failed' ? (
          <Trouble again={prices.again}>{prices.message}</Trouble>
        ) : (
          <>
            {prices.value.map(({ code, name, from, price }, i) => (
              <Row
                key={code}
                first={i === 0}
                left={<Coin code={code} />}
                name={name}
                detail={from ? `${code}, from ${from}` : code}
                sum={price === null ? undefined : format(price)}
                right={price === null && known ? <Words as="detail" muted>No price just now</Words> : undefined}
                testID={`price-${code}`}
              />
            ))}
            {known ? null : <Words as="detail" muted style={styles.none}>The prices could not be read just now.</Words>}
          </>
        )}
        <Group>From here</Group>
        <Go first name="Swap" detail="One coin for another" onPress={() => router.push('/swap')} />
        <Go name="Coins" detail="Which ones this wallet can hold" onPress={() => router.push('/assets')} />
        <Go name="Apps" detail="Others on Stellar, opened in Veil" onPress={() => router.push('/dapps')} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16 },
  none: { marginTop: 10 },
});
