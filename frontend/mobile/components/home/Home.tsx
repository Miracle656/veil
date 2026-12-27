import { useCallback, useMemo, useRef, useState } from 'react';
import { RefreshControl, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { useAnimatedScrollHandler, useAnimatedStyle, useDerivedValue, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useRouter } from 'expo-router';

import { useHiddenAmounts } from '../../hooks/useHiddenAmounts';
import { useReduceMotion } from '../../hooks/useReduceMotion';
import type { TxRecord } from '../../lib/activityFeed';
import { whenWords } from '../../lib/activityWords';
import { BLOCK_SIDE, CORNER, FADE, SIDE, TIME } from '../../theme/measures';
import { FACE } from '../../theme/type';
import { PaymentRow } from '../activity/PaymentRow';
import { PaymentSheet } from '../activity/PaymentSheet';
import { useNames } from '../activity/useNames';
import {
  Bars,
  Coin,
  Deck,
  easeOut,
  IconButton,
  mix,
  On,
  part,
  Pill,
  Row,
  Said,
  Trouble,
  useDeckLink,
  useGround,
  useMeasures,
  useRolesOf,
  Words,
  type DeckEntry,
  type DeckHandle,
} from '../kit';
import { RISE_MS, rise, useComingIn } from '../start/clocks';
import { TOP_ROW, TopRow } from '../start/TopRow';
import { BackedUp } from './BackedUp';
import { FirstTour } from './FirstTour';
import { FromEarn } from './FromEarn';
import { paintAt, placesOf, type Places } from './paint';
import { Rows } from './Rows';
import { Shares } from './Shares';
import { SilverCard } from './SilverCard';
import { TOOLS } from './tools';
import { useFacts } from './useFacts';
import { useHome, type Asset } from './useHome';
import { useSwitch } from './useSwitch';

const NAMES = { basic: 'Basic', defi: 'DeFi' } as const;
type ModeName = (typeof NAMES)[keyof typeof NAMES];
const MODES = [NAMES.basic, NAMES.defi] as const;

/**
 * Home, in both of its modes, as one screen: the silver card, what lies under it, the
 * yellow, and the deck. Everything that moves from one mode to the other has a place
 * of its own and reads one clock (useSwitch, paint.ts), so no size changes.
 */
export function Home() {
  const router = useRouter();
  const calm = useReduceMotion();
  const measures = useMeasures();
  const { height } = measures;
  const page = useGround();
  const { hidden, toggle } = useHiddenAmounts();
  const home = useHome();
  const { total, networkName } = home;
  const test = networkName === 'testnet';
  const figure = useMemo(() => (hidden || !total ? { text: '••••', unit: total?.unit ?? 'XLM' } : total), [hidden, total]);
  const places = useMemo(() => placesOf(measures, figure, test), [measures, figure, test]);

  // ── What scrolls ────────────────────────────────────────────────────────
  const body = useRef<Animated.ScrollView>(null);
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });
  const toTop = useCallback(() => body.current?.scrollTo({ y: 0, animated: !calm }), [calm]);
  const way = useSwitch({ onStart: toTop });
  const { mode, clock, defi } = way;
  const isDefi = mode === 'defi';

  // ── The deck ────────────────────────────────────────────────────────────
  const deck = useRef<DeckHandle>(null);
  const [card, setCard] = useState<string | null>(null);
  const { change } = way;
  const showDefi = useCallback(() => change('defi', true), [change]);
  useDeckLink(deck, 'tool', showDefi);
  const facts = useFacts(isDefi, hidden, card !== null);
  const cards = useMemo<DeckEntry[]>(() => TOOLS.map(({ id, name, on, line, edge, screen }) => ({ id, name, on, line, edge, screen, fact: facts.tools[id] })), [facts.tools]);
  const lower = useDerivedValue(() => {
    const down = defi.value ? 0 : paintAt(places, clock.value, 0).down;
    return down + 420 * (1 - easeOut(part(rise.value, 280, RISE_MS)));
  });

  const [refreshing, setRefreshing] = useState(false);
  const { refresh } = home;
  const pulled = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };

  const under = useAnimatedStyle(() => ({ transform: [{ translateY: paintAt(places, clock.value, defi.value).lower - (places.card + places.high + 16) }] }));
  const comingIn = useComingIn();
  const trouble = home.trouble ? (home.at ? `Not updated since ${whenWords(home.at / 1000, true)}` : home.trouble) : null;

  return (
    <View style={styles.all} testID="dashboard-screen">
      <Bars on="page" />
      <Deck
        ref={deck}
        cards={cards}
        top={places.deck}
        floor={places.floor}
        progress={way.k}
        rise={way.cards as SharedValue<number>}
        lower={lower as SharedValue<number>}
        onOpen={setCard}
        onClosed={() => setCard(null)}
      >
        <View style={[styles.all, { backgroundColor: page.bg }]}>
          <View style={[styles.under, { top: measures.top + 1 }]}>
            <View style={[styles.whole, { top: -measures.top, height }]}>
            <Animated.ScrollView
              ref={body}
              onScroll={onScroll}
              scrollEventThrottle={16}
              scrollEnabled={!isDefi}
              showsVerticalScrollIndicator={false}
              overScrollMode="never"
              refreshControl={
                <RefreshControl refreshing={refreshing} onRefresh={() => void pulled()} enabled={!isDefi} progressViewOffset={places.card} colors={[page.onButton]} progressBackgroundColor={page.button} tintColor={page.text} />
              }
              contentContainerStyle={{ minHeight: height, paddingTop: places.card + places.high + 16, paddingBottom: places.floor + 20 }}
            >
              <SilverCard
                total={total}
                test={test}
                hidden={hidden}
                onHide={toggle}
                trouble={trouble}
                again={() => void home.again()}
                onSend={() => router.push('/send')}
                onReceive={() => router.push('/receive')}
                places={places}
                clock={clock}
                defi={defi}
              />
              <Animated.View style={under} importantForAccessibility={isDefi ? 'no-hide-descendants' : 'auto'} pointerEvents={isDefi ? 'none' : 'auto'}>
                <Animated.View style={[styles.basic, comingIn]}>
                  <FirstTour />
                  <BackedUp />
                  <FromEarn />
                  <Assets assets={home.assets} trouble={home.trouble} slow={home.slow} again={home.again} hidden={hidden} onOpen={(key) => router.push(`/token/${encodeURIComponent(key)}` as never)} />
                  <Shares address={home.address} pooled={home.pooled} hidden={hidden} />
                  <Latest activity={home.activity} network={networkName} hidden={hidden} again={home.again} />
                </Animated.View>
              </Animated.View>
            </Animated.ScrollView>
            <Yellow places={places} clock={clock} defi={defi} toUse={facts.toUse} />
            </View>
          </View>
          <Top y={y}>
            <GestureDetector gesture={way.touch}>
              <View collapsable={false} style={styles.pill}>
                <Pill
                  options={MODES}
                  value={NAMES[mode]}
                  onChange={(next: ModeName) => way.press(next === NAMES.defi ? 'defi' : 'basic')}
                  at={way.at as SharedValue<number>}
                  each={70}
                  label="What Home shows"
                  testID="mode"
                />
              </View>
            </GestureDetector>
          </Top>
          <Said over={places.floor + 16} />
        </View>
      </Deck>
    </View>
  );
}

/** One solid piece from the clock down to the pill. What scrolls goes under it, and fades out over 24. */
function Top({ y, children }: { y: SharedValue<number>; children: React.ReactNode }) {
  const router = useRouter();
  const page = useGround();
  const { top } = useMeasures();
  // Begun once, when it changes, and not again with every step of the finger.
  const under = useDerivedValue(() => y.value > 4);
  const fade = useAnimatedStyle(() => ({ opacity: withTiming(under.value ? 1 : 0, { duration: TIME.calm }) }));
  const coming = useAnimatedStyle(() => ({ opacity: part(rise.value, 300, 460) }));
  return (
    <View style={styles.top} pointerEvents="box-none">
      <View style={{ backgroundColor: page.bg }}>
        <TopRow right={<IconButton icon="settings" label="Settings" onPress={() => router.push('/settings')} style={styles.settings} testID="home-settings" />} />
      </View>
      <Animated.View style={[styles.middle, { top }, coming]} pointerEvents="box-none">
        {children}
      </Animated.View>
      <Animated.View pointerEvents="none" style={[styles.fade, fade]} testID="screen-fade">
        <LinearGradient colors={[page.bg, page.clear]} style={StyleSheet.absoluteFill} />
      </Animated.View>
    </View>
  );
}

/** The yellow that rises over Basic, with its name, which goes to its corner. */
function Yellow({ places: p, clock, defi, toUse }: { places: Places; clock: SharedValue<number>; defi: SharedValue<number>; toUse: string | null }) {
  const gold = useRolesOf('gold');
  const { size, scale, high, wide, top } = p.word;
  const paint = useAnimatedStyle(() => {
    const now = paintAt(p, clock.value, defi.value);
    return { opacity: now.there ? 1 : 0, transform: [{ translateY: now.lower + now.down + 420 * (1 - easeOut(part(rise.value, 280, RISE_MS))) }] };
  });
  const word = useAnimatedStyle(() => {
    const { corner } = paintAt(p, clock.value, defi.value);
    return { transform: [{ translateX: mix(p.word.x, 0, corner) }, { translateY: mix(p.word.y, 0, corner) }, { scale: mix(1, 1 / scale, corner) }] };
  });
  const told = useAnimatedStyle(() => ({ opacity: paintAt(p, clock.value, defi.value).told }));
  return (
    <On on="gold">
      <Animated.View pointerEvents="none" style={[styles.yellow, { height: p.floodHigh, backgroundColor: gold.bg }, paint]} testID="yellow">
        <Animated.View style={[styles.word, { top, width: wide * scale + 40 }, word]}>
          <Text accessibilityRole="header" accessibilityLabel="DeFi" numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.letters, { color: gold.text, fontSize: size * scale, lineHeight: high * scale }]}>
            DEFI
          </Text>
        </Animated.View>
        {toUse ? (
          <Animated.View style={[styles.toUse, { height: p.deck - p.flood }, told]}>
            <Words as="pill" num lines={1} testID="to-use">
              {toUse}
            </Words>
          </Animated.View>
        ) : null}
      </Animated.View>
    </On>
  );
}

function Assets({ assets, trouble, slow, again, hidden, onOpen }: { assets: Asset[] | null; trouble: string | null; slow: boolean; again: () => Promise<void>; hidden: boolean; onOpen: (key: string) => void }) {
  return (
    <View testID="home-assets">
      <Words as="heading" style={styles.heading}>
        Assets
      </Words>
      {assets ? (
        assets.length > 0 ? (
          assets.map(({ key, code, name, about, sum, unknown }, i) => (
            <Row
              key={key}
              first={i === 0}
              arrow={false}
              left={unknown ? undefined : <Coin code={code} />}
              name={name}
              detail={about}
              sum={hidden ? '••' : sum}
              label={`${name}. ${hidden ? 'The amount is hidden' : unknown ? sum : `${sum} ${code}`}. ${about}`}
              onPress={() => onOpen(key)}
              testID={`asset-${code}`}
            />
          ))
        ) : (
          <Words muted>Nothing here yet. Press Receive to see your address.</Words>
        )
      ) : trouble ? (
        <Trouble again={() => void again()} testID="assets-trouble">
          {trouble}
        </Trouble>
      ) : (
        <>
          <Rows />
          {slow ? (
            <Words as="detail" muted live style={styles.slow} testID="home-slow">
              Still reading. The connection is slow.
            </Words>
          ) : null}
        </>
      )}
    </View>
  );
}

/** The last three of Activity, by name. */
function Latest({ activity, network, hidden, again }: { activity: ReturnType<typeof useHome>['activity']; network: 'testnet' | 'mainnet'; hidden: boolean; again: () => Promise<void> }) {
  const names = useNames();
  const [shown, setShown] = useState<{ tx: TxRecord | null; open: boolean }>({ tx: null, open: false });
  const { rows, settled, trouble } = activity;
  return (
    <View style={styles.latest} testID="home-activity">
      <Words as="heading" style={styles.heading}>
        Activity
      </Words>
      {rows.length > 0 ? (
        rows.slice(0, 3).map((tx, i) => <PaymentRow key={tx.id} tx={tx} names={names} network={network} hidden={hidden} first={i === 0} withDay onPress={(one) => setShown({ tx: one, open: true })} />)
      ) : trouble ? (
        <Trouble again={() => void again()} testID="activity-trouble">
          {trouble}
        </Trouble>
      ) : settled ? (
        <Words muted>Nothing here yet.</Words>
      ) : (
        <Rows count={3} />
      )}
      <PaymentSheet tx={shown.tx} visible={shown.open} onClose={() => setShown((now) => ({ ...now, open: false }))} names={names} network={network} hidden={hidden} />
    </View>
  );
}

const styles = StyleSheet.create({
  all: { flex: 1 },
  // TalkBack goes by where things are laid out. This begins below the clock, behind the solid
  // top, and what is in it reaches back up: so "Veil", the pill and Settings are read first.
  under: { position: 'absolute', left: 0, right: 0, bottom: -1, transform: [{ translateY: -1 }] },
  whole: { position: 'absolute', left: 0, right: 0 },
  basic: { paddingHorizontal: SIDE },
  heading: { marginTop: 14, marginBottom: 4 },
  latest: { marginTop: 12 },
  slow: { marginTop: 8 },
  top: { position: 'absolute', left: 0, right: 0, top: 0 },
  settings: { marginRight: -10 },
  middle: { position: 'absolute', left: 0, right: 0, height: TOP_ROW, alignItems: 'center', justifyContent: 'center' },
  pill: { height: 48, justifyContent: 'center' },
  fade: { height: FADE },
  yellow: { position: 'absolute', left: 0, right: 0, top: 0, borderTopLeftRadius: CORNER.block, borderTopRightRadius: CORNER.block, overflow: 'hidden' },
  word: { position: 'absolute', left: BLOCK_SIDE, transformOrigin: 'left top' },
  letters: { fontFamily: FACE.anton, includeFontPadding: false },
  toUse: { position: 'absolute', right: BLOCK_SIDE, top: 0, justifyContent: 'center' },
});
