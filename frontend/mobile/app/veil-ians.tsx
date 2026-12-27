/**
 * Veil-ians — the twenty figures, bought from the phone.
 *
 * The native counterpart of `frontend/wallet/app/veil-ians/page.tsx`, reading
 * the same contract and showing the same twenty. What is deliberately NOT the
 * same is the art: the web page serves the JPEGs from its own `public/`, and
 * this one loads them over the network rather than bundling 7 MB into an APK
 * that people download on mobile data.
 *
 * Three states this screen refuses to collapse, each of which has cost somebody
 * money elsewhere in this codebase:
 *
 * 1. **Sold, available, and "could not read."** A failed read offers nothing
 *    rather than offering everything.
 * 2. **No name, and could not check for one.** The gate is read from the
 *    registry; null is not "you have no name". And it is read for BOTH of the
 *    user's accounts: a name bought on the web by a phone-made wallet is on
 *    the spending account, and that account is then the one that buys.
 * 3. **Short of USDC, and could not read the balance.** Only a balance that was
 *    actually read can say someone is short.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, RefreshControl, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { ActionButton, Button, Figure as Big, Head, Line, Note, Press, Reading, Screen, Shape, Sheet, TextLink, Trouble, useGround, useMeasures, Words } from '../components/kit';
import { Text } from '../components/settings/parts';
import { getOwnAddresses, listOwn } from '../lib/ownAddresses';
import { fetchOwnedVeilIans } from '../lib/veilIansOwned';
import { errorMessage } from '../lib/errorMessage';
import { getNetworkName, type VeilNetworkName } from '../lib/network';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import {
  COLLECTION_SIZE,
  FIGURES,
  figureImageUrl,
  pad,
  type Figure,
} from '../lib/veilIansFigures';
import {
  type Purchase,
  buyFigure,
  buyFigureFromSpending,
  collectionContractId,
  formatUsdc,
  readPurchase,
  soldFigures,
  veilIanErrorMessage,
} from '../lib/veilIans';
import { linkTo } from '../services/act';
import { whatBecame } from '../services/unconfirmed';
import { useSettle } from '../services/useSettle';
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';
import { TX_VALID_SECONDS } from '../shared/lib/txValidity';

type Shelf = 'available' | 'sold' | 'yours';

export default function VeilIansScreen() {
  const router = useRouter();
  const page = useGround();
  const { width, small } = useMeasures();
  // The smart wallet's `C…` address, which is the buyer: `buy` spends its USDC
  // and `__check_auth` is what authorises the call.
  const [contractAddress, setContractAddress] = useState<string | null>(null);
  // The spending account (`G…`). It can hold the name instead, and then it is
  // the buyer: see `choosePurchase`.
  const [spendingAddress, setSpendingAddress] = useState<string | null>(null);

  const [sold, setSold] = useState<number[] | null>(null);
  const [soldReadFailed, setSoldReadFailed] = useState(false);
  const [owned, setOwned] = useState<number[]>([]);
  const [purchase, setPurchase] = useState<Purchase | null>(null);
  const buyer = purchase?.state ?? null;
  const fromSpending = purchase?.payer === 'spending';
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Kept while its sheet goes down.
  const [open, setOpen] = useState<Figure | null>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [buyError, setBuyError] = useState<string | null>(null);
  const [boughtHash, setBoughtHash] = useState<string | null>(null);
  /** Paid for, and nobody knows yet whether it went through. Until then that figure is not offered again. */
  const [unsure, setUnsure] = useState<{ id: number; network: VeilNetworkName; hash: string; until: number } | null>(null);

  const collectionId = useMemo(() => collectionContractId(), []);

  useEffect(() => {
    void getOwnAddresses().then((own) => {
      setContractAddress(own.wallet);
      setSpendingAddress(own.spending);
    });
  }, []);

  const load = useCallback(async () => {
    if (!collectionId) {
      setLoading(false);
      return;
    }
    const list = await soldFigures();
    setSold(list);
    setSoldReadFailed(list === null);
    if (contractAddress) {
      const own = { wallet: contractAddress, spending: spendingAddress };
      const [next, mine] = await Promise.all([
        readPurchase(contractAddress, spendingAddress),
        // Which ones are already this user's, on either account. A failed read
        // only leaves a piece marked "Taken" instead of "In your wallet".
        fetchOwnedVeilIans(listOwn(own)).catch(() => []),
      ]);
      setPurchase(next);
      setOwned((prev) => [...new Set([...prev, ...mine.map((item) => Number(item.tokenId))])]);
    }
    setLoading(false);
  }, [collectionId, contractAddress, spendingAddress]);

  useEffect(() => {
    void load();
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  /** null = cannot tell, which is never rendered as "available". */
  const shelfOf = useCallback(
    (id: number): Shelf | null => {
      if (owned.includes(id)) return 'yours';
      if (sold === null) return null;
      return sold.includes(id) ? 'sold' : 'available';
    },
    [sold, owned],
  );

  const available = useMemo(
    () => FIGURES.filter((f) => shelfOf(f.id) === 'available').length,
    [shelfOf],
  );

  const price = buyer ? formatUsdc(buyer.priceStroops) : '5';
  const openShelf = open ? shelfOf(open.id) : null;
  const waits = unsure !== null && unsure.id === open?.id && openShelf !== 'yours';
  const canBuy =
    Boolean(contractAddress) &&
    Boolean(collectionId) &&
    openShelf === 'available' &&
    buyer?.hasName === true &&
    !buyer.short &&
    !busy &&
    !boughtHash;

  useSettle(
    unsure && { network: unsure.network, account: contractAddress ?? '' },
    unsure?.hash ?? null,
    async ({ network }) => (unsure && (await whatBecame(network, unsure.hash, unsure.until))) || 'not-yet',
    (became) => {
      if (became === 'went-through' && unsure) setOwned((prev) => [...prev, unsure.id]);
      else if (open?.id === unsure?.id) setBuyError('It did not go through, so you did not pay for it.');
      setUnsure(null);
      void load();
    },
  );

  const handleBuy = async () => {
    if (!contractAddress || !open || !purchase) return;
    const network = getNetworkName();
    setBusy(true);
    setBuyError(null);
    try {
      // As whichever account holds the name: the contract checks the buyer.
      const hash =
        purchase.payer === 'spending'
          ? await buyFigureFromSpending(purchase.address, open.id)
          : await buyFigure(contractAddress, open.id);
      setBoughtHash(hash);
      setOwned((prev) => (prev.includes(open.id) ? prev : [...prev, open.id]));
      await load();
    } catch (err: unknown) {
      if (err instanceof UnconfirmedTransactionError) {
        setUnsure({ id: open.id, network, hash: err.hash, until: err.validUntil ?? Math.floor(Date.now() / 1000) + TX_VALID_SECONDS });
      } else if (isPasskeyCancellation(err)) {
        // Who closed the question themselves knows it: no comment.
        setBuyError(null);
      } else {
        setBuyError(veilIanErrorMessage(err, collectionId) ?? errorMessage(err));
      }
      // It may have gone while this was in flight.
      void load();
    } finally {
      setBusy(false);
    }
  };

  const closeSheet = () => {
    if (!busy) setVisible(false);
  };
  const look = (figure: Figure) => {
    setOpen(figure);
    setBuyError(null);
    setBoughtHash(null);
    setVisible(true);
  };

  const wide = (width - 32 - 12) / 2;
  // Said only when it was read. A dash or "Unknown" would be a word for nothing.
  const says = (shelf: Shelf | null) => (shelf === 'available' ? `${price} USDC` : shelf === 'sold' ? 'Taken' : shelf === 'yours' ? 'Yours' : null);
  return (
    <Screen
      testID="veil-ians-screen"
      head={<Head title="Veil-ians" />}
      refresh={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} colors={[page.onButton]} progressBackgroundColor={page.button} tintColor={page.text} />}
    >
      <View style={styles.page}>
        <Text>{`${COLLECTION_SIZE} veiled figures, one of each. ${price} USDC, for people with a Veil name. It stays yours, also when the name ends.`}</Text>
        {!collectionId ? (
          <Words as="detail" muted>
            They are bought with real money. Here you can look at them.
          </Words>
        ) : loading ? null : soldReadFailed ? (
          <Trouble again={() => void onRefresh()}>It could not be read which ones are still there, so none can be bought just now.</Trouble>
        ) : !contractAddress ? (
          <Words as="detail" muted>
            To buy one you need a wallet that opens with a passkey, and a Veil name.
          </Words>
        ) : buyer?.hasName === false ? (
          <Note below={<TextLink label="Take a Veil name" onPress={() => router.push('/names')} />}>You need a Veil name first.</Note>
        ) : buyer?.hasName === null ? (
          <Words as="detail" muted>
            It could not be read whether you have a Veil name. Pull down to try again.
          </Words>
        ) : (
          <Words as="label" testID="veil-ians-left">{available === 1 ? 'One is still there' : `${available} are still there`}</Words>
        )}

        {loading ? (
          <Reading testID="veil-ians-loading-state">
            <View style={styles.grid}>
              {[0, 1, 2, 3].map((i) => (
                <Shape key={i} width={wide} height={wide + 48} round={20} />
              ))}
            </View>
          </Reading>
        ) : (
          <View style={styles.grid}>
            {FIGURES.map((figure) => {
              const shelf = shelfOf(figure.id);
              const said = says(shelf);
              return (
                <Press key={figure.id} onPress={() => look(figure)} label={[`Veil-ian ${figure.id}`, `${figure.crown} crown`, said].filter(Boolean).join('. ')} style={{ width: wide }}>
                  <Image source={{ uri: figureImageUrl(figure.id) }} style={[styles.art, { width: wide, height: wide, backgroundColor: page.field }, shelf === 'sold' && styles.taken]} resizeMode="cover" />
                  <View style={styles.under}>
                    <Words as="name">{`#${pad(figure.id)}`}</Words>
                    {said ? (
                      <Words as="detail" muted lines={1}>
                        {said}
                      </Words>
                    ) : null}
                  </View>
                </Press>
              );
            })}
          </View>
        )}
      </View>

      <Sheet visible={visible} onClose={closeSheet} held={busy} title={open ? (boughtHash ? 'It is yours' : `Veil-ian #${pad(open.id)}`) : ''} on={boughtHash ? 'teal' : 'paper'} testID="veil-ian-sheet">
        {open ? (
          <>
            <Image source={{ uri: figureImageUrl(open.id) }} style={[styles.large, { height: small ? 200 : 300 }]} resizeMode="contain" />
            {boughtHash ? (
              <>
                <Words style={styles.said}>{fromSpending ? 'It is in your spending account, beside your Veil name.' : 'It is in your wallet, beside your money.'}</Words>
                <Button
                  label="See it there"
                  onPress={() => {
                    closeSheet();
                    router.push('/nfts');
                  }}
                />
              </>
            ) : (
              <>
                {openShelf === 'available' ? (
                  <Big size={64} unit="USDC">
                    {price}
                  </Big>
                ) : null}
                <Line first name="Crown" value={open.crown} />
                <Line name="Opening" value={open.aperture} />
                <Line name="Ornament" value={open.ornament} />
                <Line name="Colours" value={open.palette} />
                <Line name="Hem" value={open.hem} />
                {openShelf === 'available' ? <Line name="Network fee" value="Usually about 0.1 XLM" /> : null}
                <View style={styles.said}>
                  {openShelf === 'sold' && !waits ? <Words>Somebody else has this one.</Words> : null}
                  {openShelf === 'yours' ? <Words>This one is yours.</Words> : null}
                  {openShelf === 'available' && fromSpending ? (
                    <Words as="detail" testID="veil-ians-from-spending">{`Your Veil name is on your spending account. So that account pays the ${price} USDC and keeps the figure.`}</Words>
                  ) : null}
                  {openShelf === 'available' && buyer?.short ? <Words as="detail">{`You have ${formatUsdc(buyer.balanceStroops ?? 0n)} USDC in your ${fromSpending ? 'spending account' : 'wallet'}.`}</Words> : null}
                </View>
                {buyError ? (
                  <Note tone="bad" style={styles.no}>
                    {buyError}
                  </Note>
                ) : null}
                {waits ? (
                  <ActionButton label="Not known yet" doing={{ is: 'unknown', message: UNCONFIRMED_MESSAGE, link: linkTo(unsure.network, unsure.hash) }} onPress={() => undefined} testID="veil-ians-buy" />
                ) : openShelf === 'available' && collectionId ? (
                  <Button
                    label={busy ? 'Buying it' : buyer?.hasName === false ? 'You need a Veil name first' : buyer?.short ? 'Not enough USDC' : fromSpending ? `Buy it for ${price} USDC` : 'Buy it with your passkey'}
                    busy={busy}
                    disabled={!canBuy && !busy}
                    onPress={() => void handleBuy()}
                    testID="veil-ians-buy"
                  />
                ) : null}
              </>
            )}
          </>
        ) : null}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 14 },
  art: { borderRadius: 20 },
  taken: { opacity: 0.35 },
  under: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, paddingHorizontal: 4, paddingTop: 6, paddingBottom: 6 },
  large: { width: '100%', marginTop: 12, marginBottom: 12 },
  said: { marginTop: 12, marginBottom: 16, gap: 6 },
  no: { marginBottom: 12 },
});
