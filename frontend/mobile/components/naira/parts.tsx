/** What Airtime, Buy with naira, Cash out and the identity check are made of. */
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { BLOCK_SIDE, Block, Button, Caret, Figure, Head, Line, Note, sayBriefly, Screen, SmallButton, useGround, useMeasures, Words, fitAnton, type GroundName } from '../kit';
import { feeWords, localPhone, naira } from './words';

export { feeWords, localPhone, naira };
/** 4:09. */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
/** As the orders are counted: XLM to four places, USDC to two. */
export const coins = (amount: number, coin: string): string => amount.toFixed(coin.toLowerCase() === 'xlm' ? 4 : 2);

/** The number of an order, short. A press copies the whole of it. */
export function Reference({ of, testID }: { of: string; testID?: string }) {
  return <Line name="Reference" value={of.length > 16 ? `${of.slice(0, 8)}…${of.slice(-4)}` : of} mono icon="copy" onPress={() => copy(of, 'The reference is copied.')} testID={testID} />;
}

/** What somebody gets, with two places and rounded down: never more is said than comes. */
export const coinsIn = (amount: number): string => (Math.floor(amount * 100 + 1e-6) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const copy = (value: string, said: string): void => void Clipboard.setStringAsync(value).then(() => sayBriefly(said)).catch(() => undefined);

/** On the test network: what this is for, and the way to where it works. There is no test naira, so there is no button that pretends. */
export function RealMoneyOnly({ title, shout, children, testID }: { title: string; shout: string; children: string; testID?: string }) {
  const router = useRouter();
  const { small } = useMeasures();
  return (
    <Screen testID={testID ?? 'real-money-only'} head={<Head title={title} />} footOn="sand" foot={<Button label="Open Settings" onPress={() => router.push('/settings')} testID="to-network" />}>
      <Block on="sand" style={styles.block}>
        <Words as="shout" style={small ? styles.shoutSmall : styles.shout}>
          {shout}
        </Words>
        <Words>{children}</Words>
      </Block>
    </Screen>
  );
}

/** 5000 is ₦5,000, and "5000." while the kobo are typed. */
const grouped = (typed: string): string => {
  const [whole, ...rest] = typed.split('.');
  return `₦${(whole.replace(/^0+(?=\d)/, '') || '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${rest.length ? `.${rest.join('')}` : ''}`;
};

/** How large the figure of a naira page is, on every step, and the room it stands on. */
const useCashFigure = () => {
  const { width, small } = useMeasures();
  const most = small ? 84 : 120;
  return { most, room: width - 2 * BLOCK_SIDE, height: Math.ceil(most * 1.14) };
};

/**
 * The figure of a step, on every naira page. Its feet and what stands under it are at the
 * same height on every step, however long it is.
 */
export function StepFigure({ children, unit, testID }: { children: string; unit?: string; testID?: string }) {
  const { most, room, height } = useCashFigure();
  return (
    <View style={[styles.step, { height }]}>
      <Figure size={most} room={room} unit={unit} testID={testID}>
        {children}
      </Figure>
    </View>
  );
}

/** The same figure while naira are typed on Veil's own keys (the kit's Keypad), with a caret behind it. */
export function KeyedNaira({ value, testID }: { value: string; testID?: string }) {
  const ground = useGround();
  const calm = useReduceMotion();
  const { most, room, height } = useCashFigure();
  const words = grouped(value);
  const size = fitAnton(words, most, room);
  return (
    <View accessible accessibilityLabel={`Amount: ${words}`} accessibilityLiveRegion="polite" style={[styles.keyed, { height }]} testID={testID}>
      <Figure silent size={most} room={room} color={value ? ground.text : ground.muted} style={styles.bare}>
        {words}
      </Figure>
      {/* In the margin at most: the figure does not make room for it. */}
      <View style={styles.after}>
        <Caret still={calm} height={size * 0.7} foot={size * 0.146} color={ground.text} />
      </View>
    </View>
  );
}

/** A few amounts to tap instead of typing, in one row. Where they would need two, the typed figure and its price need the room more. */
export function Quick({ amounts, onPick }: { amounts: readonly number[]; onPick: (amount: number) => void }) {
  const { narrow, large } = useMeasures();
  if (narrow && large) return null;
  return (
    <View style={styles.wrap}>
      {amounts.map((amount) => (
        <SmallButton key={amount} outline label={naira(amount)} onPress={() => onPick(amount)} style={styles.quick} />
      ))}
    </View>
  );
}

/** The rate and what it makes of the amount. While it is read, and when it was not, it says so and shows no figure. */
export function Rate({ state, words, again }: { state: 'loading' | 'ready' | 'failed'; words: string; again: () => void }) {
  if (state === 'ready') return <Line name="Rate" value={words} />;
  if (state === 'loading') return <Line name="Rate" value="Asking" />;
  return (
    <Note testID="rate-failed" below={<SmallButton outline label="Try again" onPress={again} style={styles.start} testID="rate-again" />}>
      The rate could not be read just now, so there is no price to show.
    </Note>
  );
}

/** A state of an order in one block: what it is in large letters, a sentence, and what else there is to know. */
export function State({ title, on = 'sand', head, shout, words, children, foot, onBack, testID }: { title: string; on?: GroundName; head?: ReactNode; shout: string; words?: ReactNode; children?: ReactNode; foot: ReactNode; onBack?: () => void; testID?: string }) {
  const { small } = useMeasures();
  return (
    <Screen head={<Head title={title} onBack={onBack} />} footOn={on} foot={<View style={styles.foot}>{foot}</View>}>
      <Block on={on} style={styles.block} testID={testID}>
        {head}
        <Words as="shout" live style={small ? styles.stateSmall : styles.state}>
          {shout}
        </Words>
        {words ? <Words>{words}</Words> : null}
        {children}
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({
  block: { gap: 12 },
  shout: { fontSize: 56, lineHeight: 61 },
  shoutSmall: { fontSize: 42, lineHeight: 46 },
  state: { fontSize: 50, lineHeight: 55 },
  stateSmall: { fontSize: 38, lineHeight: 42 },
  step: { justifyContent: 'flex-end' },
  keyed: { flexDirection: 'row', alignItems: 'flex-end', marginRight: -BLOCK_SIDE },
  bare: { alignSelf: 'flex-end' },
  after: { marginLeft: -2, width: 0 },
  wrap: { flexDirection: 'row', gap: 8, marginTop: 6 },
  quick: { paddingHorizontal: 8, flexGrow: 1 },
  start: { alignSelf: 'flex-start', marginTop: 4 },
  foot: { gap: 10 },
});
