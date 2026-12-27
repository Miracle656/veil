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
import { loadHorizonActivityPage } from '../../lib/horizonActivity';
import { swapDestinations } from '../../lib/swapAssets';
import { parseAssetId } from '../../lib/token';
import { getWalletAddress } from '../../lib/walletStore';
import { OnNetwork } from '../../services/OnNetwork';
import { reading } from '../../services/read';
import { NO_ANSWER } from '../../services/say';
import { readSend, rounded, type Held, type SendNow } from '../../services/send';
import { useRead } from '../../services/useRead';

const SHOWN = 20;
/** 1 XLM, in its smallest units. */
const ONE = 10_000_000n;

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
  // By its issuer too, as the rows have it: another coin can have the same code.
  const coinId = code === 'XLM' && !issuer ? 'native' : `${code}:${issuer}`;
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
          const { records, partly } = await loadHorizonActivityPage(wallet, 50, undefined, { loud: true });
          const rows = records.filter((tx) => tx.coin === coinId || tx.destCoin === coinId).slice(0, SHOWN);
          // What was not read may have been in this coin.
          if (partly && !rows.length) throw new Error(NO_ANSWER);
          return rows;
        }),
      [coinId],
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
                {test ? (issuer || coin?.usd == null ? 'Test money, no value' : `Test money. 1 ${code} is ${format(coin.usd)}`) : worth === null ? (issuer && !known ? 'No price, because Veil does not know this coin' : 'No price for it just now') : `≈ ${mask(format(worth))}. 1 ${code} is ${format(coin!.usd)}`}
              </Words>
            </>
          )}
          <Pair style={styles.pair}>
            <Button label="Send" disabled={!all} onPress={() => router.push({ pathname: '/send', params: of } as never)} testID="token-send" />
            <Button label="Receive" outline onPress={() => router.push('/receive' as never)} testID="token-receive" />
          </Pair>
        </Silver>
        {canSwap ? <TextLink label={`Swap ${code}`} icon="go" onPress={() => router.push({ pathname: '/swap', params: { from: code } } as never)} testID="token-swap" /> : null}

        {now && !now.walletRead ? <Words as="detail" muted style={styles.said}>What is in your wallet could not be read just now.</Words> : null}
        {coin ? <Where coin={coin} now={now!} mask={mask} /> : null}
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
              of={coinId}
              onPress={(one) => {
                setOpen(one);
                setThere(true);
              }}
            />
          ))
        ) : (
          <Words muted>{`Nothing lately in ${code}.`}</Words>
        )}
      </View>
      <PaymentSheet tx={open} visible={there} onClose={() => setThere(false)} names={names} network={network} hidden={hidden} />
    </Screen>
  );
}

/**
 * What Stellar keeps so much XLM for. The account's other coins are known here, and a passkey's
 * wallet has two notes (lib/walletBreadcrumbs.ts). What is kept besides can be for any of the rest.
 */
function whyKept(kept: bigint, { lines, wallet, fee }: SendNow): string {
  const besides = kept - ONE - (ONE / 2n) * BigInt(lines.length);
  const noted = !!wallet && besides >= ONE;
  // When nothing can be sent, up to one fee is left over that nobody keeps.
  const more = besides - (noted ? ONE : 0n) > fee;
  const reasons = [
    '1 XLM to keep your account open',
    lines.length && '0.5 for each other coin in it',
    more && lines.length && '1 for each pool you are in',
    noted && '1 for the note that lets your passkey find this wallet on a new phone',
    more && 'up to 2 for each money link that waits',
    more && 'what your open offers hold',
  ].filter(Boolean);
  const last = reasons.pop();
  return `Stellar holds ${reasons.length ? `${reasons.join(', ')}, and ${last}` : last}. It is yours, and it cannot be sent.`;
}

/** Where it is, when it is in two places, and what of it cannot be sent. */
function Where({ coin, now, mask }: { coin: Held; now: SendNow; mask: (words: string) => string }) {
  // What can be sent of XLM is without the fee of a payment, and nobody keeps that.
  const kept = coin.account - coin.spending - (!coin.issuer && coin.spending > 0n ? now.fee : 0n);
  return (
    <View>
      {coin.wallet > 0n ? <Line name="In your wallet" value={mask(`${rounded(coin.wallet)} ${coin.code}`)} /> : null}
      {coin.wallet > 0n ? <Line name="In your spending account" value={mask(`${rounded(coin.account)} ${coin.code}`)} /> : null}
      {coin.wallet > 0n && now.walletShut ? <Words as="detail" muted style={styles.said}>{now.walletShut}</Words> : null}
      {!coin.issuer && kept > 0n ? (
        <>
          <Line first={coin.wallet === 0n} name="Kept by Stellar" value={mask(`${rounded(kept)} XLM`)} testID="token-kept" />
          <Words as="detail" muted style={styles.said}>
            {whyKept(kept, now)}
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
