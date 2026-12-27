/**
 * The coins the spending account can hold. Stellar keeps a little XLM aside for each coin
 * besides XLM, and gives it back when the coin is taken off. What can be put on is the
 * registry's list; what an issuer can do to a balance is read from the issuer, never written
 * here. What the wallet's own contract holds is said beside it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';

import { Address, Button, Coin, Figure, Head, Line, Note, Reading, Row, Screen, Shape, short, Sheet, Trouble, useGround, Words } from '../components/kit';
import { Group, Text } from '../components/settings/parts';
import {
  ASSET_REGISTRY,
  classicAccountExists,
  fetchHeldAssets,
  fetchIssuerFlags,
  getAssetControlDisclosure,
  verifiedAsset,
  type HeldAsset,
  type RegisteredAsset,
} from '../lib/assets';
import { enableTrustline, NonZeroBalanceError, removeTrustline } from '../lib/enableUsdc';
import { errorMessage } from '../lib/errorMessage';
import { fetchPrice, formatUsd, usdValue } from '../lib/fetchPrice';
import { getNetworkName } from '../lib/network';
import { calculateSpendableAfterTrustline, TRUSTLINE_RESERVE_COST_XLM } from '../lib/reserves';
import { ensureCorrectWalletAddress } from '../lib/walletRepair';
import { coinKey, formatUnits, parseUnits, readSend, rounded, type SendNow } from '../services/send';
import { BLEND_TEST_USDC_LABEL, isBlendTestUsdc } from '../shared/lib/assets';
import { freedWith } from '../shared/lib/pools/list';

type State =
  | { is: 'reading' }
  | { is: 'none' }
  | { is: 'failed'; why: string }
  | {
      is: 'ready';
      held: HeldAsset[];
      prices: Record<string, number | null>;
      /** What Send reads of both places, or null when it was not read. */
      now: SendNow | null;
      /** By code: what the issuer can do to a balance. Null: nothing, or not known. */
      issuer: Record<string, string | null>;
      /** Coins are kept by the spending account. Before it has had any XLM there is none. */
      account: boolean;
    };
type Open = { is: 'add'; coin: RegisteredAsset } | { is: 'mine'; coin: HeldAsset };

const ASIDE = `${TRUSTLINE_RESERVE_COST_XLM} XLM`;
const keyOf = ({ code, issuer }: Pick<HeldAsset, 'code' | 'issuer'>) => `${code.toUpperCase()}:${issuer}`;
/** "12.5" of "12.5000000". */
const plain = (balance: string) => {
  const units = parseUnits(balance);
  return units === null ? balance.replace(/\.0+$/, '') : rounded(units);
};

export default function CoinsScreen() {
  const page = useGround();
  const network = getNetworkName();
  const [state, setState] = useState<State>({ is: 'reading' });
  const [pulled, setPulled] = useState(false);
  const [shown, setShown] = useState<{ it: Open | null; visible: boolean }>({ it: null, visible: false });
  const [busy, setBusy] = useState(false);
  const [no, setNo] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const address = await ensureCorrectWalletAddress();
      if (!address) return setState({ is: 'none' });
      const held = await fetchHeldAssets(address);
      const [prices, issuer, now] = await Promise.all([
        Promise.all(held.map(async (coin) => [keyOf(coin), await fetchPrice(coin.code, coin.issuer).catch(() => null)] as const)),
        Promise.all(Object.values(ASSET_REGISTRY).map(async (coin) => [coin.code, getAssetControlDisclosure(await fetchIssuerFlags(coin.issuer))] as const)),
        // The same figures as in Send.
        readSend().catch(() => null),
      ]);
      setState({ is: 'ready', held, prices: Object.fromEntries(prices), issuer: Object.fromEntries(issuer), now, account: classicAccountExists() });
    } catch (error) {
      setState({ is: 'failed', why: errorMessage(error) });
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const offered = useMemo(() => {
    if (state.is !== 'ready' || !state.account) return [];
    // By its issuer too: a coin is its code and its issuer together.
    const have = new Set(state.held.map(keyOf));
    return Object.values(ASSET_REGISTRY).filter((coin) => (coin.network === undefined || coin.network === network) && coin.kind !== 'native' && !have.has(keyOf(coin)));
  }, [state, network]);

  const look = (it: Open) => {
    setNo(null);
    setSaid(null);
    setShown({ it, visible: true });
  };
  const shut = () => setShown((now) => ({ ...now, visible: false }));

  const add = async (coin: RegisteredAsset) => {
    setBusy(true);
    setNo(null);
    try {
      await enableTrustline(coin.code);
      shut();
      setSaid(`Your spending account can hold ${coin.code} now. ${ASIDE} is kept aside for it.`);
      await load();
    } catch (error) {
      setNo(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const takeOff = async (coin: HeldAsset) => {
    setBusy(true);
    setNo(null);
    try {
      const { freedXlm } = await removeTrustline(coin.code);
      shut();
      setSaid(`${coin.code} is off your spending account, and ${freedXlm} XLM is yours to use again.`);
      await load();
    } catch (error) {
      setNo(error instanceof NonZeroBalanceError ? `There is still ${plain(error.balance)} ${coin.code} here. Send or swap it first.` : errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const { it } = shown;
  return (
    <Screen
      testID="assets-screen"
      head={<Head title="Coins" />}
      refresh={
        <RefreshControl
          refreshing={pulled}
          onRefresh={() => {
            setPulled(true);
            void load().finally(() => setPulled(false));
          }}
          colors={[page.onButton]}
          progressBackgroundColor={page.button}
          tintColor={page.text}
        />
      }
    >
      <View style={styles.page}>
        <Text>{`XLM is always there. For every other coin Stellar keeps ${ASIDE} of yours aside, and gives it back when you take the coin off.`}</Text>
        {said ? (
          <Note tone="good" style={styles.said} testID="assets-said">
            {said}
          </Note>
        ) : null}
        {state.is === 'reading' ? (
          <Reading testID="assets-loading-state">
            <Shape width="40%" height={40} />
            <Shape height={56} />
            <Shape height={56} />
            <Shape height={56} />
          </Reading>
        ) : state.is === 'none' ? (
          <Words muted>There is no wallet on this phone yet.</Words>
        ) : state.is === 'failed' ? (
          <Trouble
            again={() => {
              setState({ is: 'reading' });
              void load();
            }}
          >
            {state.why}
          </Trouble>
        ) : (
          <>
            {state.now === null ? null : (
              <>
                <Words as="label" style={styles.free}>
                  Free to use
                </Words>
                <Figure size={64} unit="XLM" testID="assets-free">
                  {rounded(state.now.coins[0].spending)}
                </Figure>
                <InWallet of={state.now.coins.slice(0, 1)} network={network} />
              </>
            )}

            <Group>In your spending account</Group>
            {state.held.length === 0 ? (
              <Words muted>{state.account ? 'Only XLM so far.' : 'Nothing yet.'}</Words>
            ) : (
              state.held.map((coin, i) => {
                const known = verifiedAsset(coin.code, coin.issuer, network);
                const blend = isBlendTestUsdc(coin.code, coin.issuer, network);
                return (
                  <Row
                    key={keyOf(coin)}
                    first={i === 0}
                    left={known || blend ? <Coin code={coin.code} /> : undefined}
                    name={blend ? BLEND_TEST_USDC_LABEL : coin.code}
                    detail={known ? `From ${known.issuerName}` : blend ? 'Test dollars for Yield' : `Not verified by Veil, from ${short(coin.issuer)}`}
                    sum={plain(coin.balance)}
                    onPress={() => look({ is: 'mine', coin })}
                    testID={`coin-${coin.code}`}
                  />
                );
              })
            )}
            {state.now ? <InWallet of={state.now.coins.slice(1)} network={network} /> : null}
            {!state.now?.walletRead ? <Words as="detail" muted style={styles.there}>What is in your wallet could not be read just now.</Words> : null}

            {!state.account ? (
              <>
                <Group>More coins</Group>
                <Words muted>Bring some XLM into your spending account first. Then other coins can be added here.</Words>
              </>
            ) : offered.length > 0 ? (
              <>
                <Group>You can add</Group>
                {offered.map((coin, i) => (
                  <Row key={coin.code} first={i === 0} left={<Coin code={coin.code} />} name={coin.name} detail={`${coin.code}, from ${coin.issuerName}`} onPress={() => look({ is: 'add', coin })} testID={`add-${coin.code}`} />
                ))}
              </>
            ) : null}
          </>
        )}
      </View>

      <Sheet visible={shown.visible && it?.is === 'add'} onClose={shut} held={busy} title={it?.is === 'add' ? `Add ${it.coin.code}` : ''} testID="add-sheet">
        {it?.is === 'add' && state.is === 'ready' ? (
          <Adding coin={it.coin} free={state.now ? state.now.coins[0].spending : null} can={state.issuer[it.coin.code]} busy={busy} no={no} onAdd={() => void add(it.coin)} />
        ) : null}
      </Sheet>
      <Sheet visible={shown.visible && it?.is === 'mine'} onClose={shut} held={busy} title={it?.is === 'mine' ? it.coin.code : ''} testID="coin-sheet">
        {it?.is === 'mine' && state.is === 'ready' ? (
          <Mine coin={it.coin} worth={network === 'testnet' ? null : usdValue(it.coin.balance, state.prices[keyOf(it.coin)] ?? null)} known={verifiedAsset(it.coin.code, it.coin.issuer, network)} can={state.issuer[it.coin.code]} busy={busy} no={no} onOff={() => void takeOff(it.coin)} />
        ) : null}
      </Sheet>
    </Screen>
  );
}

/** What the wallet's contract holds of these coins. It is not added up: a coin can be taken off when the spending account has none of it. */
function InWallet({ of, network }: { of: SendNow['coins']; network: 'mainnet' | 'testnet' }) {
  return of.map((coin) => {
    const name = isBlendTestUsdc(coin.code, coin.issuer, network) ? BLEND_TEST_USDC_LABEL : coin.code;
    return coin.wallet > 0n ? <Words key={coinKey(coin)} as="detail" muted style={styles.there}>{`${rounded(coin.wallet)} ${name} ${coin.account > 0n ? 'more ' : ''}is in your wallet.`}</Words> : null;
  });
}

function Adding({ coin, free, can, busy, no, onAdd }: { coin: RegisteredAsset; free: bigint | null; can: string | null; busy: boolean; no: string | null; onAdd: () => void }) {
  const after = free === null ? null : calculateSpendableAfterTrustline(formatUnits(free), 1);
  return (
    <>
      <Line first name="What it is" value={coin.name} />
      <Line name="Who makes it" value={coin.homeDomain ? `${coin.issuerName}, ${coin.homeDomain}` : coin.issuerName} />
      <Line name="Kept aside, comes back" value={ASIDE} />
      {after ? <Line name="Free to use after that" value={`${after.projectedSpendable} XLM`} testID="assets-after" /> : null}
      {can ? <Words as="detail" style={styles.can}>{can}</Words> : null}
      <View style={styles.room} />
      {no ? <Note tone="bad" style={styles.no}>{no}</Note> : null}
      <Button label={busy ? `Adding ${coin.code}` : `Add ${coin.code}`} busy={busy} onPress={onAdd} testID="add-confirm" />
    </>
  );
}

function Mine({ coin, worth, known, can, busy, no, onOff }: { coin: HeldAsset; worth: number | null; known: RegisteredAsset | null; can: string | null; busy: boolean; no: string | null; onOff: () => void }) {
  const empty = Number(coin.balance) === 0;
  const aside = `${freedWith(coin.emptyPools ?? 0)} XLM`;
  return (
    <>
      <Figure size={96} unit={coin.code}>
        {plain(coin.balance)}
      </Figure>
      {worth !== null && !empty ? <Line first name="Worth about" value={formatUsd(worth)} /> : null}
      <Line name="Who makes it" value={known ? known.issuerName : 'Not verified by Veil'} />
      <Line name="Kept aside for it" value={aside} />
      <Words as="label" muted style={styles.address}>
        The address it is issued from
      </Words>
      <Address label="The issuer's address">{coin.issuer}</Address>
      {known && can ? <Words as="detail" style={styles.can}>{can}</Words> : null}
      <View style={styles.room} />
      {no ? <Note tone="bad" style={styles.no}>{no}</Note> : null}
      {/* Only what the registry knows can be taken off, because its issuer has to be certain. */}
      {!known ? null : empty ? (
        <Button label={busy ? 'Taking it off' : `Take it off, ${aside} comes back`} busy={busy} onPress={onOff} testID="coin-off" />
      ) : (
        <Words as="detail" muted>{`To take ${coin.code} off your spending account, send or swap all of it first.`}</Words>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16 },
  said: { marginVertical: 10 },
  free: { marginTop: 12 },
  there: { marginTop: 8 },
  can: { marginTop: 12 },
  room: { height: 20 },
  no: { marginBottom: 12 },
  address: { marginTop: 14, marginBottom: 6, fontFamily: 'Inter_400Regular' },
});
