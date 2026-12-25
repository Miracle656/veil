import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Redirect, router, useLocalSearchParams, type Href } from 'expo-router';

import {
  ActionButton,
  Address,
  Block,
  Button,
  Code,
  Coin,
  Coins,
  Deck,
  Field,
  Figure,
  Hairline,
  Head,
  Icon,
  IconButton,
  Keypad,
  Line,
  Mark,
  Note,
  On,
  Pair,
  Pill,
  Plant,
  Press,
  Reading,
  Row,
  Screen,
  Sheet,
  SmallButton,
  Stack,
  Switch,
  TAB_BAR,
  Tag,
  TextLink,
  Trouble,
  Words,
  sayBriefly,
  useDeckLink,
  useGround,
  useMeasures,
  type DeckEntry,
  type DeckHandle,
  type GroundName,
  type Stage,
} from '../components/kit';

/*
 * Development only: every shared part, and the deck, with invented content. Open it
 * with `node scripts/dev-go.mjs /ui`, or `/ui?show=deck`, `/ui?show=receive`.
 * In a build for people this address leads Home.
 */

if (__DEV__) (globalThis as { veilGo?: (to: string) => void }).veilGo = (to) => router.push(to as Href);

export default function Parts() {
  const { show } = useLocalSearchParams<{ show?: string }>();
  if (!__DEV__) return <Redirect href="/" />;
  if (show === 'deck') return <DeckOfParts />;
  if (show === 'receive') return <ReceiveOfParts />;
  return <AllParts />;
}

const INVENTED = <Tag>Invented</Tag>;
/** Not an address: the letters of one, for its shape. */
const LETTERS = `GINVENTED${'ABCD2345'.repeat(6)}`.slice(0, 56);
const LONG_LETTERS = `MINVENTED${'EFGH6723'.repeat(8)}`.slice(0, 69);

const STEPS = ['checking', 'passkey', 'sending', 'sent', 'unknown', 'cancelled', 'refused'] as const;
const SAYS: Partial<Record<(typeof STEPS)[number], string>> = {
  unknown: 'The network did not confirm it, so it may still have gone through. Look at the transaction before you try again.',
  refused: 'Refused by the wallet. Market is not on your list.',
};

function AllParts() {
  const [side, setSide] = useState<'Long' | 'Short'>('Long');
  const [times, setTimes] = useState<'1x' | '2x' | '3x' | '5x' | '10x'>('5x');
  const [on, setOn] = useState(true);
  const [amount, setAmount] = useState('25');
  const [step, setStep] = useState<(typeof STEPS)[number] | null>(null);
  const [sheet, setSheet] = useState(false);
  const [name, setName] = useState('');
  const [stage, setStage] = useState<Stage>(3);
  const doing = step ? { is: step, message: SAYS[step], link: 'https://stellar.expert/explorer/testnet' } : null;
  const next = () => setStep((now) => STEPS[(now ? STEPS.indexOf(now) + 1 : 0) % STEPS.length]);

  return (
    <Screen
      testID="parts"
      head={<Head title="Parts" right={INVENTED} />}
      footOn="sand"
      foot={<ActionButton label="Put in with your passkey" onPress={next} doing={doing} sent={{ label: 'Done', onPress: () => setStep(null) }} testID="act" />}
    >
      <View style={styles.part}>
        <Words muted>Everything on this page is invented. It shows the parts, not a wallet.</Words>
        <Words as="heading">Figures</Words>
        <Figure size={120} unit="XLM">9,985</Figure>
        <Figure size={120} unit="XLM">1,234,567</Figure>
        <Words as="heading">Pills and switches</Words>
        <View style={styles.across}>
          <Pill options={['Long', 'Short'] as const} value={side} onChange={setSide} label="Long or short" testID="side" />
          <Switch label="A switch" value={on} onChange={setOn} />
          <IconButton icon="minus" label="Less" ring />
          <IconButton icon="plus" label="More" ring />
        </View>
        <Pill fill options={['1x', '2x', '3x', '5x', '10x'] as const} value={times} onChange={setTimes} label="How many times" />
        <Words as="heading">Rows</Words>
        <View>
          <Row first left={<Coin code="XLM" />} name="Stellar Lumens" detail="An invented price" sum="9,985" />
          <Row left={<Coin code="USDC" />} name="Kemi paid you" detail="Her own deposit address" sum="+5" unit="XLM" gain />
          <Row left={<Coins codes={['XLM', 'USDC']} />} name="XLM and USDC" detail="A pool" onPress={() => sayBriefly('A word in passing. It goes by itself.')} testID="passing" />
        </View>
        <Hairline />
        <Reading />
        <Trouble again={() => undefined}>Stellar did not answer. Nothing is shown that was not read.</Trouble>
      </View>
      {(['sand', 'gold', 'teal', 'lilac'] as GroundName[]).map((name) => (
        <Ground key={name} on={name} />
      ))}
      <Block>
        <Words as="heading">An address and its code</Words>
        <View style={styles.code}>
          <Code size={224} label="An invented code">{LONG_LETTERS}</Code>
        </View>
        <Address>{LONG_LETTERS}</Address>
        <Hairline style={styles.gap} />
        <Address size={19}>{LETTERS}</Address>
        <Words as="heading" style={styles.gap}>A plant</Words>
        <View style={styles.across}>
          <Plant key={stage} height={176} stage={stage} />
          <SmallButton label="Grow it again" outline onPress={() => setStage((now) => ((now + 1) % 4) as Stage)} />
        </View>
        <Figure size={152} unit="XLM">{amount || '0'}</Figure>
        <Keypad value={amount} onChange={setAmount} />
        <SmallButton label="Open a sheet" onPress={() => setSheet(true)} style={styles.gap} testID="open-sheet" />
        <Note tone="good" style={styles.gap}>Bought. The wallet allowed it.</Note>
      </Block>
      <Sheet visible={sheet} onClose={() => setSheet(false)} title="How much a day?" on="lilac" testID="sheet">
        <Figure size={88} unit="XLM">4</Figure>
        <Field label="A name" value={name} onChange={setName} placeholder="Tunde" after={<Words as="label" muted>XLM</Words>} trouble={name.length > 12 ? 'At most 12 letters.' : null} testID="name" />
        <Line first name="An invented line" value="0.00001 XLM" />
        <Button label="Change it with your passkey" onPress={() => setSheet(false)} style={styles.gap} />
        <Button label="Take the key away" outline onPress={() => setSheet(false)} style={styles.gap} />
      </Sheet>
    </Screen>
  );
}

function Ground({ on }: { on: GroundName }) {
  return (
    <Block on={on} grow={false} style={styles.stacked}>
      <View style={styles.across}>
        <Words as="strip">{on}</Words>
        <Mark size={30} />
        <Icon name="agent" />
        <Tag>Invented</Tag>
      </View>
      <Words muted>Quieter words, and what a button looks like here.</Words>
      <Pair>
        <Button label="Take out" outline />
        <Button label="Put in" icon="plus" />
      </Pair>
      <Button label="Type an amount" disabled />
      <TextLink label="Show the address again" />
    </Block>
  );
}

// ── The deck ───────────────────────────────────────────────────────────────

function DeckOfParts() {
  const deck = useRef<DeckHandle>(null);
  const { width, height, top, bottom, small, narrow } = useMeasures();
  const k = useSharedValue(0);
  const rise = useSharedValue(1000);
  const comeUp = () => {
    rise.value = 0;
    rise.value = withTiming(560, { duration: 560, easing: Easing.linear });
  };
  useDeckLink(deck, 'tool');
  const card = small ? 140 : 148;
  const flood = top + 66 + card + (small ? 12 : 14);
  const bar = useAnimatedStyle(() => ({ transform: [{ translateY: (TAB_BAR + bottom + 4) * Math.min(1, k.value * 1.6) }] }));
  const cards: DeckEntry[] = [
    { id: 'perps', name: 'Perps', on: 'gold', edge: true, line: 'Gain or lose as a price moves', fact: 'Up to 10x', screen: () => <Tool title="Perps" on="gold" headOn="ink" /> },
    { id: 'yield', name: 'Yield', on: 'teal', line: 'Lend dollars, earn interest', fact: '4.00 USDC lent out', screen: () => <Lent /> },
    { id: 'chain', name: 'Other chains', on: 'sand', line: 'Bring USDC into this wallet', fact: '9 chains', screen: () => <Tool title="Other chains" on="sand" /> },
    { id: 'limits', name: 'Agent limits', on: 'lilac', line: 'Your agent pays only shops you pick', fact: '2 of 4 XLM left', screen: () => <Tool title="Agent limits" on="lilac" /> },
    { id: 'pools', name: 'Pools', on: 'ink', line: 'Earn a share of each swap’s fee', fact: '1 XLM + 1.97 USDC', screen: () => <Tool title="Pools" on="ink" footOn="sand" /> },
  ];
  return (
    <On on="ink">
      <View style={styles.home}>
        <Deck ref={deck} cards={cards} top={flood + (small ? 56 : 84)} floor={TAB_BAR + bottom} progress={k} rise={rise}>
          <Screen on="ink" still head={<Head title="Invented" right={INVENTED} />}>
            <On on="silver">
              <Press label="Bring the cards up again" onPress={comeUp} style={[styles.silver, { height: card }]}>
                <Figure silent size={56} unit="XLM">9,985</Figure>
              </Press>
            </On>
          </Screen>
          <On on="gold">
            <View style={[styles.flood, { top: flood, height: height - flood, width }]}>
              <Words as="strip" style={!small && styles.defi}>DeFi</Words>
              <Words as="pill">{narrow ? '10.00 USDC' : '10.00 USDC to use'}</Words>
            </View>
          </On>
        </Deck>
        <Animated.View style={[styles.bar, { height: TAB_BAR + bottom }, bar]}>
          <Hairline />
        </Animated.View>
      </View>
    </On>
  );
}

function Lent() {
  const { small } = useMeasures();
  const facts: [string, string][] = [['Lent out now', '92.61%'], ['Free to take out', '22,209.90 USDC'], ['Who can change it', 'One key'], ['Price against the guard', '+248.87%'], ['Checked by', 'Nobody, it is invented']];
  return (
    <Screen on="teal" head={<Head title="Yield" right={INVENTED} />} foot={<Pair><Button label="Take out" outline /><Button label="Put in" /></Pair>}>
      <View style={styles.lent}>
        <Plant height={small ? 116 : 176} />
        <View style={styles.beside}>
          <Words as="label">Yours, lent out</Words>
          <Figure size={small ? 64 : 92}>4.00</Figure>
          <Words as="detail" muted>USDC. The plant grows with what you put in.</Words>
        </View>
      </View>
      <View style={styles.part}>
        <Words as="heading">How Veil knows</Words>
        <View>
          {facts.map(([name, value]) => (
            <Line key={name} name={name} value={value} onPress={() => undefined} />
          ))}
        </View>
      </View>
    </Screen>
  );
}

function Tool({ title, on, headOn, footOn }: { title: string; on: GroundName; headOn?: GroundName; footOn?: GroundName }) {
  const { line } = useGround();
  return (
    <Screen on={on} headOn={headOn} footOn={footOn} head={<Head title={title} right={INVENTED} />} foot={<Button label="The one button" />}>
      <View style={styles.part}>
        <Figure size={84}>2 of 4</Figure>
        {Array.from({ length: 12 }, (_, i) => (
          <Row key={i} first={!i} name={`Invented row ${i + 1}`} detail="It scrolls under the head" style={{ borderColor: line }} />
        ))}
      </View>
    </Screen>
  );
}

function WhoPaid() {
  const { small } = useMeasures();
  const [names, setNames] = useState(['Kemi', 'Bola', 'Chidi', 'Ada']);
  const [paid, setPaid] = useState(['Kemi', 'Bola']);
  const [open, setOpen] = useState('Ada');
  return (
    <Screen on="ink" still head={<Head title="Who paid?" right={INVENTED} />}>
      <View style={styles.who}>
        <Words as="heading" style={styles.grow}>Your own address, with a name tag on it.</Words>
        <SmallButton label="New" icon="plus" onPress={() => setNames((now) => ['Zainab', 'Tolu', 'Ngozi', 'Musa', 'Tunde'].slice(0, now.length < 9 ? 5 : 0).concat(['Kemi', 'Bola', 'Chidi', 'Ada']))} testID="more-people" />
      </View>
      <Stack
        open={open}
        onOpen={setOpen}
        people={names.map((name) => {
          const has = paid.includes(name);
          return {
            id: name,
            name,
            on: has ? 'teal' : 'sand',
            words: has ? 'Paid 5 XLM' : 'Waiting for 5 XLM',
            icon: has ? 'check' : undefined,
            news: `${name} paid 5 XLM.`,
            content: has ? (
              <>
                <Figure size={small ? 120 : 150}>+5 XLM</Figure>
                <Words>All you asked for. It is invented, like everything here.</Words>
                <TextLink label="Show the address again" />
              </>
            ) : (
              <>
                <Code size={small ? 150 : 224} label="An invented code">{LONG_LETTERS}</Code>
                <Address style={styles.gap}>{LONG_LETTERS}</Address>
              </>
            ),
            foot: has ? undefined : <Button label={`${name} pays (invented)`} onPress={() => setPaid((now) => [...now, name])} testID="pays" />,
          };
        })}
      />
    </Screen>
  );
}

/** One card at the foot of a screen: Receive, and "Who paid?". */
function ReceiveOfParts() {
  const deck = useRef<DeckHandle>(null);
  const { height, bottom, small } = useMeasures();
  useDeckLink(deck, 'card');
  const strip = small ? 88 : 112;
  return (
    <Deck
      ref={deck}
      top={height - bottom - strip}
      cards={[{ id: 'who', name: 'Who paid?', on: 'ink', line: 'Give each person their own address', fact: '2 of 4 paid', screen: () => <WhoPaid /> }]}
    >
      <Screen head={<Head title="Receive" right={INVENTED} />}>
        <Block style={{ paddingBottom: strip + bottom + 20 }}>
          <Code label="An invented code">{LETTERS}</Code>
          <Address size={19} style={styles.gap}>{LETTERS}</Address>
          <Words as="detail" muted>Not an address. Nothing can be sent to it.</Words>
        </Block>
      </Screen>
    </Deck>
  );
}

const styles = StyleSheet.create({
  part: { paddingHorizontal: 20, gap: 16, paddingBottom: 20 },
  across: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 14 },
  code: { paddingVertical: 14 },
  gap: { marginTop: 14 },
  stacked: { gap: 12, paddingBottom: 20, marginTop: 0 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 20, paddingRight: 16, paddingBottom: 20, paddingTop: 2 },
  grow: { flex: 1 },
  home: { flex: 1, backgroundColor: '#0F0F0F' },
  silver: { marginHorizontal: 16, marginTop: 6, borderRadius: 28, padding: 18, backgroundColor: '#C6CACF' },
  flood: { position: 'absolute', left: 0, backgroundColor: '#FDDA24', borderTopLeftRadius: 32, borderTopRightRadius: 32, paddingHorizontal: 20, paddingTop: 10, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  defi: { fontSize: 60, lineHeight: 64 },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#0F0F0F' },
  lent: { flexDirection: 'row', alignItems: 'flex-end', gap: 22, paddingLeft: 28, paddingRight: 20, paddingBottom: 16 },
  beside: { flex: 1, paddingBottom: 6 },
});
