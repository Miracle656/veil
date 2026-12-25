/** What Airtime, Buy with naira, Cash out and the identity check are made of. */
import { useState, type ReactNode, type Ref } from 'react';
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';

import { FACE } from '../../theme/type';
import { BLOCK_SIDE, Block, Button, Head, Line, Note, sayBriefly, Screen, SmallButton, useGround, useMeasures, Words, fitAnton, type GroundName } from '../kit';

/** ₦5,000, and ₦5,000.50 only when there are kobo. */
export const naira = (n: number): string => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
/** 4:09. */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
/** As the orders are counted: XLM to four places, USDC to two. */
export const coins = (amount: number, coin: string): string => amount.toFixed(coin.toLowerCase() === 'xlm' ? 4 : 2);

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

/**
 * An amount of naira as it is typed: the figure of the screen, in groups of three, and
 * smaller only to fit. The phone's own number keys write it into a field that lies
 * over the figure and shows nothing itself, because a field does not set Anton on the
 * line of the words beside it.
 */
export function TypedNaira({ value, onChange, label, input, ref, testID }: { value: string; onChange: (typed: string) => void; label: string; input?: Omit<TextInputProps, 'value' | 'onChangeText' | 'style'>; ref?: Ref<TextInput>; testID?: string }) {
  const ground = useGround();
  const { width, small } = useMeasures();
  const [on, setOn] = useState(false);
  const most = small ? 72 : 104;
  const words = grouped(value);
  const size = fitAnton(words, most, width - 2 * BLOCK_SIDE - 16);
  return (
    <View style={[styles.typed, { height: Math.ceil(most * 1.14) }]}>
      <Words
        importantForAccessibility="no"
        maxFontSizeMultiplier={1}
        lines={1}
        color={value ? ground.text : ground.muted}
        style={{ fontFamily: FACE.anton, fontSize: size, lineHeight: Math.ceil(size * 1.14) }}
      >
        {words}
      </Words>
      {on ? <View style={[styles.caret, { height: size * 0.7, backgroundColor: ground.text }]} /> : null}
      <TextInput
        keyboardType="number-pad"
        maxLength={12}
        {...input}
        ref={ref}
        value={value}
        onChangeText={onChange}
        onFocus={() => setOn(true)}
        onBlur={() => setOn(false)}
        // Its letters are not seen, so what is typed always goes to the end.
        selection={{ start: value.length, end: value.length }}
        caretHidden
        accessibilityLabel={label}
        selectionColor={ground.clear}
        testID={testID}
        style={[StyleSheet.absoluteFill, { color: ground.clear }]}
      />
    </View>
  );
}

/** Four amounts to tap instead of typing. */
export function Quick({ amounts, onPick }: { amounts: readonly number[]; onPick: (amount: number) => void }) {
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
  typed: { flexDirection: 'row', alignItems: 'center' },
  caret: { width: 3, marginLeft: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quick: { paddingHorizontal: 16, flexGrow: 1 },
  start: { alignSelf: 'flex-start', marginTop: 4 },
  foot: { gap: 10 },
});
