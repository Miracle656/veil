import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { PaymentRow } from '../../components/activity/PaymentRow';
import { PaymentSheet } from '../../components/activity/PaymentSheet';
import { useNames } from '../../components/activity/useNames';
import { Button, Coin, Figure, Head, Line, Pair, Reading, Screen, Shape, Silver, TextLink, Trouble, Words, short, useMeasures } from '../../components/kit';
import { useCurrency } from '../../hooks/useCurrency';
import { useHiddenAmounts } from '../../hooks/useHiddenAmounts';
import type { TxRecord } from '../../lib/activityFeed';
import { fetchIssuerFlags, getAssetControlDisclosure, verifiedAsset } from '../../lib/assets';
import { loadHorizonActivity } from '../../lib/horizonActivity';
import { swapDestinations } from '../../lib/swapAssets';
import { parseAssetId } from '../../lib/token';
import { getWalletAddress } from '../../lib/walletStore';
import { OnNetwork } from '../../services/OnNetwork';
import { reading } from '../../services/read';
import { readSend, rounded, type Held } from '../../services/send';
import { useRead } from '../../services/useRead';

const SHOWN = 20;

export default function TokenRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const asset = parseAssetId((Array.isArray(id) ? id[0] : id) || 'XLM');
  return (
    <OnNetwork
      waiting={
        <Screen testID="token-screen" head={<Head title={asset.code} />}>
          <View style={styles.body}>
            <Reading />
          </View>
        </Screen>
      }
    >
      {(network) => <Token key={`${asset.code}:${asset.issuer}`} asset={asset} network={network} />}
    </OnNetwork>
  );
}

/** One coin: how much of it there is and where, what may happen to it, and what came and went. */
function Token({ asset, network }: { asset: { code: string; issuer: string | null }; network: 'mainnet' | 'testnet' }) {
  const { code, issuer } = asset;
  const router = useRouter();
  const { small } = useMeasures();
  const { hidden, mask } = useHiddenAmounts();
  const { format } = useCurrency();
  const names = useNames();
  const funds = useRead(readSend, { every: 30_000 });
  const feed = useRead(
    useCallback(
      () =>
        reading(async () => {
          const wallet = await getWalletAddress();
          if (!wallet) return [];
          return (await loadHorizonActivity(wallet, 50)).filter((tx) => tx.asset === code || tx.destAsset === code).slice(0, SHOWN);
        }),
      [code],
    ),
  );
  const control = useRead(useMemo(() => (issuer ? async () => getAssetControlDisclosure(await fetchIssuerFlags(issuer)) : null), [issuer]));
  const [open, setOpen] = useState<TxRecord | null>(null);
  const [there, setThere] = useState(false);

  const now = funds.is === 'ready' ? funds.value : null;
  const coin = now?.coins.find((held) => held.code === code && held.issuer === issuer);
  const all = coin ? coin.account + coin.wallet : 0n;
  const known = issuer ? verifiedAsset(code, issuer, network) : null;
  const worth = coin?.usd != null ? coin.usd * (Number(all) / 1e7) : null;
  // What one is worth is told; what test money is worth would be a lie.
  const test = network === 'testnet';
  const canSwap = swapDestinations(network).some((one) => one.code === code && one.issuer === issuer);
  const of = issuer ? { asset: code, issuer } : { asset: code };

  return (
    <Screen testID="token-screen" head={<Head title={code} />}>
      <View style={styles.body}>
        <Silver style={styles.card}>
          <View style={styles.name}>
            <Coin code={code} size={32} />
            <Words as="name">{issuer ? (known?.name ?? code) : 'Stellar Lumens'}</Words>
          </View>
          {funds.is === 'reading' ? (
            // As high as what comes, so that the buttons stay where they are.
            <>
              <Shape width="70%" height={small ? 83 : 110} />
              <Shape width="50%" height={20} />
            </>
          ) : funds.is === 'failed' ? (
            <Trouble again={funds.again} testID="token-trouble">
              {funds.message}
            </Trouble>
          ) : (
            <>
              <Figure size={small ? 72 : 96} unit={code} label={hidden ? 'Amount hidden' : undefined} testID="token-figure">
                {hidden ? '••••' : rounded(all)}
              </Figure>
              <Words as="label" style={styles.plain}>
                {test ? (issuer || coin?.usd == null ? 'Test money, no value' : `Test money. 1 ${code} is ${format(coin.usd)}`) : worth === null ? 'No price for it just now' : `≈ ${mask(format(worth))}. 1 ${code} is ${format(coin!.usd)}`}
              </Words>
            </>
          )}
          <Pair style={styles.pair}>
            <Button label="Send" disabled={!all} onPress={() => router.push({ pathname: '/send', params: of } as never)} testID="token-send" />
            <Button label="Receive" outline onPress={() => router.push('/receive' as never)} testID="token-receive" />
          </Pair>
        </Silver>
        {canSwap ? <TextLink label={`Swap ${code}`} icon="go" onPress={() => router.push({ pathname: '/swap', params: { from: code } } as never)} testID="token-swap" /> : null}

        {coin ? <Where coin={coin} shut={now!.walletShut} mask={mask} /> : null}
        {issuer ? <Line name="Issued by" value={known ? `${known.issuerName}, ${short(issuer)}` : short(issuer)} mono={!known} /> : null}
        {issuer && !known ? <Words as="detail" style={styles.said}>Veil does not know who issues this coin. Anybody can give a coin any name.</Words> : null}
        {control.is === 'ready' && control.value ? <Words as="detail" muted style={styles.said}>{control.value}</Words> : null}

        <Words as="heading" style={styles.heading}>
          Activity
        </Words>
        {feed.is === 'reading' ? (
          <Reading>
            <Shape height={44} />
            <Shape height={44} />
          </Reading>
        ) : feed.is === 'failed' ? (
          <Trouble again={feed.again}>{feed.message}</Trouble>
        ) : feed.value.length ? (
          feed.value.map((tx, i) => (
            <PaymentRow
              key={tx.id}
              tx={tx}
              names={names}
              network={network}
              first={!i}
              hidden={hidden}
              withDay
              of={code}
              onPress={(one) => {
                setOpen(one);
                setThere(true);
              }}
            />
          ))
        ) : (
          <Words muted>{`Nothing has come or gone in ${code} yet.`}</Words>
        )}
      </View>
      <PaymentSheet tx={open} visible={there} onClose={() => setThere(false)} names={names} network={network} hidden={hidden} />
    </Screen>
  );
}

/** Where it is, when it is in two places, and what of it cannot be sent. */
function Where({ coin, shut, mask }: { coin: Held; shut: string | null; mask: (words: string) => string }) {
  const kept = coin.account - coin.spending;
  return (
    <View>
      {coin.wallet > 0n ? <Line name="In your wallet" value={mask(`${rounded(coin.wallet)} ${coin.code}`)} /> : null}
      {coin.wallet > 0n ? <Line name="In your spending account" value={mask(`${rounded(coin.account)} ${coin.code}`)} /> : null}
      {coin.wallet > 0n && shut ? <Words as="detail" muted style={styles.said}>{shut}</Words> : null}
      {!coin.issuer && kept > 0n ? (
        <>
          <Line first={coin.wallet === 0n} name="Kept by Stellar" value={mask(`${rounded(kept)} XLM`)} testID="token-kept" />
          <Words as="detail" muted style={styles.said}>
            Stellar holds 1 XLM to keep an account open, 0.5 more for each other coin it holds, and 1 more for each pool you are in. It is yours, and it cannot be sent.
          </Words>
        </>
      ) : null}
      {coin.issuer && kept > 0n ? <Line name="Held by your open offers" value={mask(`${rounded(kept)} ${coin.code}`)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 6, gap: 4 },
  card: { padding: 20, gap: 8, marginBottom: 8 },
  name: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  plain: { fontFamily: 'Inter_400Regular' },
  pair: { marginTop: 14 },
  said: { paddingBottom: 12 },
  heading: { marginTop: 18, marginBottom: 4 },
});
