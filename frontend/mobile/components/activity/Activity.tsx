import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { useHiddenAmounts } from '../../hooks/useHiddenAmounts';
import { useNetwork } from '../../hooks/useNetwork';
import { hydrateActivityFeed, movementKey, useActivityFeed, type TxRecord } from '../../lib/activityFeed';
import { byDay, saysOf } from '../../lib/activityWords';
import { getBillOrders } from '../../lib/billOrders';
import { loadHorizonActivityPage } from '../../lib/horizonActivity';
import { getNetworkName } from '../../lib/network';
import { getNairaOrders } from '../../lib/nairaOrders';
import { noteHistory, walletOn, watchPayments } from '../../lib/newPayments';
import { movementOfEvent } from '../../lib/notifiedEvents';
import { getWalletAddress } from '../../lib/walletStore';
import { NO_ANSWER, say } from '../../services/say';
import { SIDE, TAB_BAR } from '../../theme/measures';
import { NairaOrderHistory } from '../NairaOrderHistory';
import { Head, Pill, Screen, Sheet, SmallButton, Tag, TextLink, Trouble, useGround, useMeasures, Words } from '../kit';
import { Rows } from '../home/Rows';
import { PATIENCE_MS } from '../home/patience';
import { PaymentRow } from './PaymentRow';
import { PaymentSheet } from './PaymentSheet';
import { useNames } from './useNames';

const FILTERS = ['All', 'Sent', 'Received', 'DeFi'] as const;
type Filter = (typeof FILTERS)[number];
/** What a filter without anything to show says. */
const NOTHING: Record<Filter, string> = {
  All: 'Nothing here yet. Payments you send and receive will show here.',
  Sent: 'Nothing sent yet.',
  Received: 'Nothing received yet.',
  DeFi: 'Nothing from the DeFi tools yet.',
};
const PAGE = 100;
const NONE: TxRecord[] = [];
type Page = { older: string | null; inContract: boolean };
const NO_PAGE: Page = { older: null, inContract: false };

/**
 * Everything that happened, newest first, under its days. A notification leads here
 * with the event it was about (`eventId`, `eventType`), and that payment opens.
 */
export function Activity() {
  const { eventId, eventType } = useLocalSearchParams<{ eventId?: string; eventType?: string }>();
  const router = useRouter();
  const page = useGround();
  const { bottom } = useMeasures();
  const { networkName } = useNetwork();
  const { hidden } = useHiddenAmounts();
  const names = useNames();
  const feed = useActivityFeed();
  const [filter, setFilter] = useState<Filter>('All');
  const [state, setState] = useState<{ on: string; settled: boolean; trouble: string | null; first: TxRecord[] } & Page>({ on: networkName, settled: false, trouble: null, first: NONE, ...NO_PAGE });
  const now = state.on === networkName ? state : { settled: false, trouble: null, first: NONE, ...NO_PAGE };
  // The feed gets only whole pages, because notifications take what comes into it later for new.
  const rows = feed.length > 0 ? feed : now.first;
  const [turning, setTurning] = useState<'older' | 'older-failed' | 'pull' | null>(null);
  const [shown, setShown] = useState<{ tx: TxRecord | null; open: boolean }>({ tx: null, open: false });

  /** The event whose payment was opened, so that reading again does not open it again. */
  const openedFor = useRef<string | null>(null);
  const openEvent = useCallback(
    (records: TxRecord[]) => {
      if (!eventId || openedFor.current === eventId) return;
      const ofType = records.filter((record) => record.type === eventType);
      // One payment can have another id now than when it was announced: then the movement itself is compared,
      // and what is left is its transaction, which can be told in other rows now.
      const movement = movementOfEvent(eventId);
      const tx =
        ofType.find((record) => record.id === eventId) ??
        (movement ? (ofType.find((record) => movementKey(record) === movement) ?? records.find(({ hash }) => !!hash && movement.startsWith(`${hash}|`))) : undefined);
      if (!tx) return;
      openedFor.current = eventId;
      setShown({ tx, open: true });
      router.setParams({ eventId: undefined, eventType: undefined });
    },
    [eventId, eventType, router],
  );

  const read = useCallback(async () => {
    const address = await getWalletAddress().catch(() => null);
    if (!address) return setState({ on: networkName, settled: true, trouble: null, first: NONE, ...NO_PAGE });
    const settle = (now: { trouble: string } | { trouble: null; first: TxRecord[] }) => setState((was) => ({ ...(was.on === networkName ? was : { first: NONE, ...NO_PAGE }), on: networkName, settled: true, ...now }));
    const failed = (trouble: string) => settle({ trouble });
    const wait = () => setTimeout(() => failed(NO_ANSWER), PATIENCE_MS);
    let late = wait();
    const onPayments = (records: TxRecord[]) => {
      if (getNetworkName() !== networkName) return;
      clearTimeout(late);
      if (records.length > 0) settle({ trouble: null, first: records });
      // It answered, but the wallet's own payments can still come.
      else late = wait();
    };
    try {
      const { records, nextCursor, ended } = await loadHorizonActivityPage(address, PAGE, undefined, { loud: true, onPayments });
      // The payments of one money never stand among those of the other.
      if (getNetworkName() !== networkName) return;
      const of = walletOn(networkName, address);
      await noteHistory(of, records);
      if (getNetworkName() !== networkName) return;
      watchPayments(of);
      hydrateActivityFeed(records, { merge: true });
      setState({ on: networkName, settled: true, trouble: null, first: NONE, older: ended ? null : nextCursor, inContract: address.startsWith('C') });
      openEvent(records);
    } catch (error) {
      failed(say(error));
    } finally {
      clearTimeout(late);
    }
  }, [networkName, openEvent]);
  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const readOlder = async () => {
    const address = await getWalletAddress().catch(() => null);
    if (!address || !now.older) return;
    setTurning('older');
    try {
      const { records, nextCursor, ended } = await loadHorizonActivityPage(address, PAGE, now.older);
      if (getNetworkName() !== networkName) return setTurning(null);
      hydrateActivityFeed(records, { merge: true });
      setState((was) => ({ ...was, older: ended ? null : nextCursor }));
      setTurning(null);
    } catch {
      setTurning('older-failed');
    }
  };
  const pulled = async () => {
    setTurning('pull');
    await read();
    setTurning(null);
  };

  const days = useMemo(
    () => byDay(filter === 'All' ? rows : rows.filter((tx) => saysOf(tx, names, networkName).kind === filter), (tx) => tx.timestamp),
    [rows, filter, names, networkName],
  );

  return (
    <View style={styles.all} testID="activity-screen">
      <Screen
        clear={TAB_BAR}
        head={<Head place title="Activity" right={networkName === 'testnet' ? <Tag /> : <NairaOrders />} />}
        refresh={<RefreshControl refreshing={turning === 'pull'} onRefresh={() => void pulled()} colors={[page.onButton]} progressBackgroundColor={page.button} tintColor={page.text} />}
      >
        <View style={styles.body}>
          {now.trouble ? (
            <Trouble again={() => void read()} testID="activity-trouble">
              {rows.length > 0 ? `This may be out of date. ${now.trouble}` : now.trouble}
            </Trouble>
          ) : null}
          {days.map(({ day, rows: some }) => (
            <View key={day}>
              <Words as="heading" style={styles.day}>
                {day}
              </Words>
              {some.map((tx, i) => (
                <PaymentRow key={tx.id} tx={tx} names={names} network={networkName} hidden={hidden} first={i === 0} onPress={(one) => setShown({ tx: one, open: true })} />
              ))}
            </View>
          ))}
          {days.length === 0 && !now.trouble ? (
            now.settled ? (
              <Words muted style={styles.nothing}>
                {rows.length === 0 ? NOTHING.All : NOTHING[filter]}
              </Words>
            ) : (
              <Rows count={5} />
            )
          ) : null}
          {now.older ? (
            <View style={styles.older}>
              {turning === 'older-failed' ? (
                <Words as="detail" muted live>
                  The older ones could not be read just now.
                </Words>
              ) : null}
              <SmallButton outline label={turning === 'older' ? 'Reading' : 'Show older'} busy={turning === 'older'} onPress={() => void readOlder()} testID="load-older" />
            </View>
          ) : now.settled && now.inContract && rows.length > 0 ? (
            <Words as="detail" muted style={styles.end}>
              The network keeps some payments to a wallet’s own address for a few days only, so older ones can be missing here.
            </Words>
          ) : null}
        </View>
      </Screen>
      <View style={[styles.filters, { bottom: TAB_BAR + bottom + 16 }]} pointerEvents="box-none">
        <Pill options={FILTERS} value={filter} onChange={setFilter} label="Show" style={styles.pill} testID="activity-filter" />
      </View>
      <PaymentSheet tx={shown.tx} visible={shown.open} onClose={() => setShown((was) => ({ ...was, open: false }))} names={names} network={networkName} hidden={hidden} />
    </View>
  );
}

/** Real money: where a purchase or a cash-out in naira stands. Only for somebody who has made one on this phone. */
function NairaOrders() {
  const [any, setAny] = useState(false);
  const [open, setOpen] = useState(false);
  // Each time the screen comes to the front: the first order is made while it stays behind.
  useFocusEffect(
    useCallback(() => {
      let here = true;
      Promise.all([getNairaOrders(), getBillOrders()])
        .then(([orders, bills]) => {
          if (here) setAny(orders.length + bills.length > 0);
        })
        .catch(() => undefined);
      return () => {
        here = false;
      };
    }, []),
  );
  if (!any) return null;
  return (
    <>
      <TextLink label="In naira" hint="Shows what you bought and paid out in naira" onPress={() => setOpen(true)} testID="naira-orders" />
      <Sheet visible={open} onClose={() => setOpen(false)} title="In naira" testID="naira-sheet">
        <NairaOrderHistory />
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  all: { flex: 1 },
  // Room for the pill that floats over the end of the list.
  body: { paddingHorizontal: SIDE, paddingBottom: 72 },
  day: { marginTop: 14, marginBottom: 4 },
  nothing: { marginTop: 14 },
  older: { alignItems: 'center', gap: 8, paddingTop: 16 },
  end: { paddingTop: 16 },
  filters: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  pill: { alignSelf: 'center' },
});
