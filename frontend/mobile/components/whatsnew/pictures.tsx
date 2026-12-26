import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, ReduceMotion, useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';

import type { WhatsNewCard } from '../../lib/whatsNew';
import { BIG, BIG_LINE, paintAt, placesOf, rising, T_DEFI, UNIT_PART } from '../home/paint';
import { TOOLS } from '../home/tools';
import {
  Button,
  Code,
  Deck,
  Figure,
  Icon,
  IconButton,
  mix,
  Note,
  On,
  Pair,
  part,
  Pill,
  Plant,
  Row,
  Silver,
  SmallButton,
  Stack,
  Tag,
  TextLink,
  useGround,
  useMeasures,
  useRolesOf,
  Words,
  type DeckEntry,
  type DeckHandle,
  type GroundName,
  type StackEntry,
} from '../kit';
import { AssetMark } from '../perps/AssetMark';
import { MARKET_ROW, picture } from '../perps/picture';
import { PriceChart } from '../perps/PriceChart';
import { TopRow } from '../start/TopRow';
import { XLM_POINTS } from './xlm';

/*
 * The pictures of What's new: the app's own parts with an example in them, drawn at
 * the size of this phone and made smaller as a whole, so they are sharp and cost one
 * scale. They read nothing and nobody can press them. Only the card that is seen has
 * its picture, and what moves in it does so once.
 */

const FRAME = 6;
/** About as high as the last one was, so a card has its picture at once and not a moment after its words. */
let lastTall = 0;

export function Picture({ card, plays }: { card: WhatsNewCard; plays: boolean }) {
  const { width, small } = useMeasures();
  const ground = useGround();
  const [tall, setTall] = useState(lastTall);
  const scale = (width - 2 * 16 - 2 * FRAME) / width;
  const edge = ground.dark ? ground.button : ground.text;
  return (
    <View
      style={[styles.window, { borderColor: edge, marginTop: small ? 12 : 16 }]}
      onLayout={(e) => {
        lastTall = e.nativeEvent.layout.height - 2 * FRAME;
        setTall(lastTall);
      }}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      testID={`picture-${card.id}`}
    >
      {tall > 0 ? (
        <View style={[styles.phone, { width, height: tall / scale, transform: [{ scale }] }]}>
          <On on="page">{PICTURES[card.id]({ plays, tall: tall / scale })}</On>
        </View>
      ) : null}
    </View>
  );
}

type Drawn = { plays: boolean; /** What is seen of the phone. */ tall: number };
const PICTURES: Record<WhatsNewCard['id'], (how: Drawn) => ReactNode> = {
  'mode-switch': (how) => <HomeTurns {...how} />,
  perps: (how) => <PerpsMoves {...how} />,
  yield: (how) => <YieldGrows grow={how.plays} />,
  'deposit-addresses': (how) => <AdaPays {...how} />,
  'agent-limits': (how) => <WalletRefuses {...how} />,
};

/** Runs `then` after `ms`, when the picture moves at all; without movement it shows the end. */
function useLater(plays: boolean, ms: number, then: () => void): void {
  const what = useRef(then);
  useEffect(() => {
    if (!plays) return;
    const wait = setTimeout(() => what.current(), ms);
    return () => clearTimeout(wait);
  }, [plays, ms]);
}

const Ground = ({ on, children, style }: { on: GroundName; children: ReactNode; style?: object }) => {
  const { bg } = useRolesOf(on);
  return (
    <On on={on}>
      <View style={[styles.all, { backgroundColor: bg }, style]}>{children}</View>
    </On>
  );
};

// ── 1. The switch, and a card that comes out ────────────────────────────────

/** Covered, as with the eye closed: no sum here can be taken for somebody's own. */
const HAS = { text: '••••', unit: 'XLM' };

function HomeTurns({ plays }: Drawn) {
  const measures = useMeasures();
  const p = useMemo(() => placesOf(measures, HAS, true), [measures]);
  const deck = useRef<DeckHandle>(null);
  const t = useSharedValue(plays ? 0 : T_DEFI);
  const page = useGround();
  const gold = useRolesOf('gold');
  const thumb = useDerivedValue(() => paintAt(p, t.value, 1).a);
  const rise = useDerivedValue(() => rising(t.value, 1));
  const [defi, setDefi] = useState(!plays);

  useEffect(() => {
    if (!plays) return;
    const waits = [
      setTimeout(() => {
        setDefi(true);
        t.value = withTiming(T_DEFI, { duration: T_DEFI, easing: Easing.linear, reduceMotion: ReduceMotion.Never });
      }, 900),
      setTimeout(() => deck.current?.open('yield'), 900 + T_DEFI + 420),
      setTimeout(() => deck.current?.close(), 900 + T_DEFI + 420 + 600 + 1300),
    ];
    return () => {
      waits.forEach(clearTimeout);
      cancelAnimation(t);
    };
  }, [plays, t]);

  const card = useAnimatedStyle(() => ({ height: paintAt(p, t.value, 1).card }));
  const figure = useAnimatedStyle(() => {
    const { a } = paintAt(p, t.value, 1);
    return { transform: [{ translateY: mix(p.figure.basicY, p.figure.defiY, a) }, { scale: mix(p.figure.basic, p.figure.defi, a) }] };
  });
  const long = useAnimatedStyle(() => ({ opacity: 1 - part(paintAt(p, t.value, 1).a, 0.15, 0.5) }));
  const beside = useAnimatedStyle(() => ({ opacity: part(paintAt(p, t.value, 1).a, 0.6, 1) }));
  const buttons = useAnimatedStyle(() => ({ transform: [{ translateY: paintAt(p, t.value, 1).card - 72 }] }));
  const flood = useAnimatedStyle(() => {
    const { down, there } = paintAt(p, t.value, 1);
    return { opacity: there ? 1 : 0, transform: [{ translateY: down }] };
  });
  const word = useAnimatedStyle(() => {
    const { corner } = paintAt(p, t.value, 1);
    return { transform: [{ translateX: mix(p.word.x, 0, corner) }, { translateY: mix(p.word.y, 0, corner) }, { scale: mix(p.word.scale, 1, corner) }] };
  });
  const cards: DeckEntry[] = TOOLS.map(({ id, name, on, line, edge }) => ({
    id,
    name,
    on,
    line,
    edge,
    fact: FACTS[id],
    screen: () => (id === 'yield' ? <YieldInCard /> : null),
  }));

  return (
    <View style={{ height: measures.height, transform: [{ translateY: -(measures.top - 4) }] }}>
      <Deck ref={deck} still cards={cards} top={p.deck} floor={p.floor} rise={rise}>
        <View style={[styles.all, { backgroundColor: page.bg }]}>
          <TopRow right={<Icon name="settings" />} />
          <View style={[styles.pill, { top: measures.top + 6 }]}>
            <Pill options={['Basic', 'DeFi']} value={defi ? 'DeFi' : 'Basic'} onChange={() => undefined} each={70} at={thumb} />
          </View>
          <Animated.View style={[styles.money, { top: p.card, width: p.wide }, card]}>
            <Silver style={styles.all}>
              <Animated.View style={[styles.tag, long]}>
                <Tag>Example</Tag>
              </Animated.View>
              <Animated.View style={[styles.tag, styles.right, beside]}>
                {p.short ? null : <Tag>Example</Tag>}
              </Animated.View>
              <View style={styles.eye}>
                <Icon name="eyeOff" />
              </View>
              <Animated.View style={[styles.figure, figure]}>
                <Words as="shout" style={styles.big} maxFontSizeMultiplier={1}>
                  {HAS.text}
                </Words>
                <Words as="shout" style={styles.unit} maxFontSizeMultiplier={1}>
                  {HAS.unit}
                </Words>
              </Animated.View>
              <Animated.View style={[styles.buttons, buttons]}>
                <Pair>
                  <Button label="Send" style={styles.low} />
                  <Button label="Receive" outline style={styles.low} />
                </Pair>
              </Animated.View>
            </Silver>
          </Animated.View>
          <Animated.View style={[styles.flood, { top: p.flood, height: p.floodHigh, backgroundColor: gold.bg }, flood]}>
            <On on="gold">
              <Animated.View style={[styles.word, { top: p.word.top }, word]}>
                <Words as="shout" lines={1} maxFontSizeMultiplier={1} style={{ fontSize: p.word.size, lineHeight: p.word.high }}>
                  DeFi
                </Words>
              </Animated.View>
              <View style={[styles.use, { height: p.deck - p.flood }]}>
                <Words as="label">10.00 USDC to use</Words>
              </View>
            </On>
          </Animated.View>
        </View>
      </Deck>
    </View>
  );
}

const FACTS: Partial<Record<string, string>> = { perps: 'Up to 10x', yield: '4.00 USDC lent out', 'cross-chain': '9 chains', 'agent-limits': '2 of 4 XLM left', pools: '1 XLM + 1.97 USDC' };

const YieldInCard = () => {
  const { top } = useMeasures();
  return (
    <View style={[styles.all, { paddingTop: top + 60 }]}>
      <YieldGrows grow={false} />
    </View>
  );
};

// ── 2. The leverage goes from 5x to 10x ─────────────────────────────────────

const PRICE = 0.12061;
const HOUR = 3_600_000;
const END = 48 * HOUR;
const POINTS = XLM_POINTS.map((p, i) => ({ time: (i / (XLM_POINTS.length - 1)) * END, average: p / 100_000 }));
const EXAMPLES = { 5: { size: '15', gone: '$0.09794', share: 0.188, below: '18.8% below now' }, 10: { size: '50', gone: '$0.11000', share: 0.088, below: '8.8% below now' } } as const;

function PerpsMoves({ plays }: Drawn) {
  const { width, small, text } = useMeasures();
  const [lev, setLev] = useState<5 | 10>(plays ? 5 : 10);
  useLater(plays, 1500, () => setLev(10));
  const high = small ? 268 : 372;
  const now = EXAMPLES[lev];
  const at = useMemo(
    () => picture({ width, height: high, small, text, long: true, price: PRICE, points: POINTS, now: END, liquidation: PRICE * (1 - now.share) }),
    [width, high, small, text, now.share],
  );
  return (
    <Ground on="ink">
      <On on="gold">
        <View style={{ height: high, backgroundColor: useRolesOf('gold').bg, overflow: 'hidden' }}>
          <PriceChart
            at={at}
            words={{ price: '$0.12061', change: '+6.16% in 24 hours', since: 'Last 2 days', away: null, none: null, leverage: `${lev}x` }}
            width={width}
            height={high}
            small={small}
            long
            reading={false}
          />
          <View style={styles.market}>
            <View style={styles.pair}>
              <AssetMark code="XLM" size={24} />
              <Words as="label">XLM-USD</Words>
              <Icon name="down" size={18} weight={2} />
            </View>
            <Pill options={['Long', 'Short']} value="Long" onChange={() => undefined} />
          </View>
        </View>
      </On>
      <Lose gone={now.gone} below={now.below} />
      <View style={styles.put}>
        <Figure size={small ? 38 : 44} unit="USDC" unitSize={16} room={120} style={styles.own}>
          5
        </Figure>
        <Words as="small" muted style={styles.grow}>
          {`You put in.\nIt trades like ${lev * 5}.`}
        </Words>
        <IconButton icon="minus" label="Less" ring />
        <IconButton icon="plus" label="More" ring />
      </View>
      <View style={styles.side}>
        <Pill options={['1x', '2x', '3x', '5x', '10x']} value={`${lev}x`} onChange={() => undefined} fill />
      </View>
    </Ground>
  );
}

function Lose({ gone, below }: { gone: string; below: string }) {
  const { down } = useGround();
  const { small } = useMeasures();
  return (
    <View style={styles.lose}>
      <Words as="detail" style={styles.grow}>
        If XLM falls to this, you lose your 5 USDC
      </Words>
      <View style={styles.end}>
        <Figure size={small ? 38 : 44} room={190} align="right" color={down} style={styles.own}>
          {gone}
        </Figure>
        <Words as="small" color={down}>
          {below}
        </Words>
      </View>
    </View>
  );
}

// ── 3. The plant grows ──────────────────────────────────────────────────────

const PLACES = [
  ['TestnetV2', '30.42%'],
  ['Testnet v2.1', '18.15%'],
  ['DeFindex', '0.00%'],
] as const;
const KNOWN = [
  ['Lent out now', '92.61%'],
  ['Free to take out', '22,209.90 USDC'],
  ['Who can change it', 'One key'],
  ['Checked by', 'Code4rena, Certora'],
] as const;

function YieldGrows({ grow }: { grow: boolean }) {
  const { small } = useMeasures();
  return (
    <Ground on="teal" style={{ paddingTop: 8 }}>
      <View style={[styles.lent, { gap: small ? 16 : 22, paddingLeft: small ? 18 : 26 }]}>
        <Plant height={small ? 116 : 176} grow={grow} />
        <View style={[styles.grow, styles.lentWords]}>
          <Words as="label">Yours, lent out</Words>
          <Figure size={small ? 64 : 92} room={190}>
            4.00
          </Figure>
          <Words as="detail" muted>
            USDC. The plant grows with what you put in.
          </Words>
        </View>
      </View>
      <View style={styles.places}>
        {PLACES.map(([name, rate], i) => (
          <Place key={name} name={name} rate={rate} chosen={!i} />
        ))}
      </View>
      <View style={styles.facts}>
        <Words as="heading">How Veil knows</Words>
        <Words as="detail" muted style={styles.read}>
          Read from Stellar. Tap a line to see it.
        </Words>
        {KNOWN.map(([name, value]) => (
          <Fact key={name} name={name} value={value} />
        ))}
      </View>
    </Ground>
  );
}

function Place({ name, rate, chosen }: { name: string; rate: string; chosen: boolean }) {
  const { width } = useMeasures();
  const { text, line, muted } = useGround();
  return (
    <View style={[styles.place, { borderTopColor: chosen ? text : line }]}>
      <Words as="small" lines={1} color={chosen ? text : muted} style={chosen && styles.bold} maxFontSizeMultiplier={1}>
        {name}
      </Words>
      <Figure size={32} color={chosen ? text : muted} room={(width - 52) / 3 - 2}>
        {rate}
      </Figure>
      <Words as="small" lines={1} color={chosen ? text : muted} maxFontSizeMultiplier={1} adjustsFontSizeToFit minimumFontScale={0.7} style={styles.tight}>
        a year, estimated
      </Words>
    </View>
  );
}

function Fact({ name, value }: { name: string; value: string }) {
  const { line } = useGround();
  return (
    <View style={[styles.fact, { borderTopColor: line }]}>
      <Words as="label" muted style={styles.plain}>
        {name}
      </Words>
      <View style={styles.pair}>
        <Words as="label">{value}</Words>
        <Icon name="go" size={16} weight={2} />
      </View>
    </View>
  );
}

// ── 4. Ada pays ─────────────────────────────────────────────────────────────

/** An address with a number in it, only to draw a code. It is the design's example, on the test network. */
const ADA = 'MAFCHAJFVI75AIM4DLVI3IRHRXSI7Y2S2KHQCSTX2LEDELAYHE5LKZLAJWA5DXVW75PWW';

function AdaPays({ plays, tall }: Drawn) {
  const { small, bottom } = useMeasures();
  // What the window leaves under the three names: the sum is never cut by its edge.
  const room = tall - 14 - 3 * (small ? 58 : 72);
  const [paid, setPaid] = useState(!plays);
  useLater(plays, 1700, () => setPaid(true));
  const people: StackEntry[] = [
    { id: 'kemi', name: 'Kemi', on: 'teal', icon: 'check', words: 'Paid 5 XLM', content: null },
    { id: 'bola', name: 'Bola', on: 'teal', icon: 'check', words: 'Paid 5 XLM', content: null },
    paid
      ? {
          id: 'ada',
          name: 'Ada',
          on: 'teal',
          icon: 'check',
          words: 'Paid 5 XLM',
          content: (
            <>
              <Figure size={Math.max(32, Math.min(small ? 120 : 150, room / 1.14))}>+5 XLM</Figure>
              <Words style={styles.came}>All you asked for. It came in at 5:22 PM, and it is ready to spend.</Words>
              <TextLink label="Show the address again" />
            </>
          ),
        }
      : { id: 'ada', name: 'Ada', on: 'sand', words: 'Waiting for 5 XLM', content: <Code size={Math.max(48, Math.min(small ? 188 : 224, room - 12))}>{ADA}</Code> },
  ];
  return (
    <Ground on="ink" style={{ paddingTop: 14 }}>
      {/* It ends where the window ends, so nothing keeps free what Android needs. */}
      <View style={{ height: tall + bottom }}>
        <Stack people={people} open="ada" onOpen={() => undefined} need={0} />
      </View>
    </Ground>
  );
}

// ── 5. The wallet refuses ───────────────────────────────────────────────────

function WalletRefuses({ plays, tall }: Drawn) {
  const { small } = useMeasures();
  const { bg } = useRolesOf('lilac');
  const [refused, setRefused] = useState(!plays);
  const [long, setLong] = useState(0);
  useLater(plays, 1700, () => setRefused(true));
  const down = useSharedValue(0);
  // The refusal is the point: where the window is too low for it the picture moves up to it.
  const over = Math.max(0, long - tall);
  useEffect(() => {
    down.value = refused ? withTiming(over, { duration: plays ? 320 : 0, reduceMotion: ReduceMotion.Never }) : 0;
  }, [refused, over, plays, down]);
  const move = useAnimatedStyle(() => ({ transform: [{ translateY: -down.value }] }));
  return (
    <On on="lilac">
      <View style={[styles.all, { backgroundColor: bg }]}>
        <Animated.View style={[styles.limits, move]} onLayout={(e) => setLong(e.nativeEvent.layout.height)}>
          <Words as="detail" muted style={{ marginBottom: 12 }}>
            XLM the agent may still spend today
          </Words>
          <View style={styles.boxes}>
            {[0, 1, 2, 3].map((i) => (
              <Box key={i} spent={i < 2} high={small ? 56 : 72} />
            ))}
          </View>
          <Words as="heading" style={{ marginTop: small ? 18 : 32 }}>
            Shops it may pay
          </Words>
          <Words as="detail" muted>
            The wallet keeps this list, not the agent.
          </Words>
          <Shop icon="cup" name="Cafe" detail="On your list. 1 XLM a time" does="Buy" first />
          <Shop icon="book" name="Bookshop" detail="On your list. 1 XLM a time" does="Buy" />
          <Shop icon="basket" name="Market" detail="Not on your list" does="Try it" />
          <Note tone={refused ? 'bad' : 'quiet'} icon={refused ? undefined : 'agent'} style={styles.note}>
            {refused ? 'Refused by the wallet. Market is not on your list.' : 'Let it buy something. It has its own key.'}
          </Note>
        </Animated.View>
      </View>
    </On>
  );
}

const Shop = ({ icon, name, detail, does, first }: { icon: 'cup' | 'book' | 'basket'; name: string; detail: string; does: string; first?: boolean }) => (
  <Row name={name} detail={detail} left={<Icon name={icon} size={26} weight={1.7} />} right={<SmallButton label={does} outline />} first={first} high={72} />
);

function Box({ spent, high }: { spent: boolean; high: number }) {
  const { text, outline, bg, muted } = useGround();
  return (
    <View style={[styles.box, { height: high }, spent ? { backgroundColor: text } : { borderWidth: 1.5, borderColor: outline }]}>
      {spent ? <Icon name="check" size={26} weight={2.6} color={bg} /> : <Words as="shout" color={muted} style={styles.one} maxFontSizeMultiplier={1}>1</Words>}
    </View>
  );
}

const styles = StyleSheet.create({
  window: { flex: 1, minHeight: 0, marginHorizontal: 16, borderRadius: 32, borderWidth: FRAME, overflow: 'hidden', backgroundColor: '#0F0F0F' },
  phone: { position: 'absolute', left: 0, top: 0, transformOrigin: 'left top', overflow: 'hidden' },
  all: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  own: { alignSelf: 'auto' },
  bold: { fontFamily: 'Inter_600SemiBold' },
  plain: { fontFamily: 'Inter_400Regular' },
  tight: { letterSpacing: -0.2 },
  side: { paddingHorizontal: 16 },
  end: { alignItems: 'flex-end' },
  pair: { flexDirection: 'row', alignItems: 'center', gap: 8 },

  pill: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', justifyContent: 'center' },
  money: { position: 'absolute', left: 16 },
  tag: { position: 'absolute', left: 12, top: 10, height: 48, justifyContent: 'center' },
  right: { left: undefined, right: 66 },
  eye: { position: 'absolute', right: 24, top: 22 },
  figure: { position: 'absolute', left: 18, top: 0, flexDirection: 'row', alignItems: 'flex-end', transformOrigin: 'left top' },
  big: { fontSize: BIG, lineHeight: BIG_LINE },
  unit: { fontSize: BIG * UNIT_PART, lineHeight: 47, marginLeft: 10, marginBottom: 12 },
  buttons: { position: 'absolute', left: 20, right: 20, top: 0 },
  low: { minHeight: 52, height: 52 },
  flood: { position: 'absolute', left: 0, right: 0, borderTopLeftRadius: 32, borderTopRightRadius: 32 },
  word: { position: 'absolute', left: 20, transformOrigin: 'left top' },
  use: { position: 'absolute', right: 20, top: 0, justifyContent: 'center' },

  market: { position: 'absolute', left: 16, right: 16, top: 0, height: MARKET_ROW - 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  lose: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: 4 },
  put: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 20, marginVertical: 12 },

  lent: { flexDirection: 'row', alignItems: 'flex-end', paddingRight: 16 },
  lentWords: { paddingBottom: 6 },
  places: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, marginTop: 16 },
  place: { flex: 1, borderTopWidth: 3, paddingVertical: 8 },
  facts: { padding: 20 },
  read: { marginTop: 2, marginBottom: 6 },
  fact: { minHeight: 48, borderTopWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },

  came: { marginTop: 6, marginBottom: 6 },

  limits: { position: 'absolute', left: 0, right: 0, top: 0, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 14 },
  boxes: { flexDirection: 'row', gap: 8 },
  box: { flex: 1, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  one: { fontSize: 28, lineHeight: 34 },
  note: { marginTop: 8 },
});
