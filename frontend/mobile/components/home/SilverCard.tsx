import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { CORNER, SIDE } from '../../theme/measures';
import { FACE } from '../../theme/type';
import { rise } from '../start/clocks';
import { Button, easeOut, IconButton, mix, part, Press, Reading, Shape, Silver, Tag, useGround, useMeasures, Words } from '../kit';
import { BIG, BIG_LINE, paintAt, UNIT_PART, type Places } from './paint';
import type { Total } from './useHome';

const DOTS = '••••';

/**
 * The money, on silver. From Basic to DeFi one view changes its height; the figure,
 * the words and the two buttons only move, over silver that lies still.
 */
export function SilverCard({
  total,
  test,
  hidden,
  onHide,
  trouble,
  again,
  onSend,
  onReceive,
  places: p,
  clock,
  defi,
}: {
  /** Null while nothing was read. */
  total: Total | null;
  /** Test money, and it says so in both modes. */
  test: boolean;
  hidden: boolean;
  onHide: () => void;
  /** The last reading failed: since when the figure is, or that there is none. */
  trouble: string | null;
  again: () => void;
  onSend: () => void;
  onReceive: () => void;
  places: Places;
  clock: SharedValue<number>;
  defi: SharedValue<number>;
}) {
  const { height } = useMeasures();
  const card = useAnimatedStyle(() => {
    const now = paintAt(p, clock.value, defi.value);
    return { height: now.card, transform: [{ translateY: (1 - easeOut(part(rise.value, 40, 620))) * (height - p.card) }] };
  });
  const figure = useAnimatedStyle(() => {
    const { a } = paintAt(p, clock.value, defi.value);
    return { transform: [{ translateY: mix(p.figure.basicY, p.figure.defiY, a) }, { scale: mix(p.figure.basic, p.figure.defi, a) }] };
  });
  const failed = useAnimatedStyle(() => ({ transform: [{ translateY: mix((p.high - 26) / 2 - 24, 10, paintAt(p, clock.value, defi.value).a) }] }));
  const buttons = useAnimatedStyle(() => ({ transform: [{ translateY: paintAt(p, clock.value, defi.value).card - 72 }] }));
  const basicWords = useAnimatedStyle(() => ({ opacity: 1 - part(paintAt(p, clock.value, defi.value).a, 0.15, 0.5) }));
  const defiWords = useAnimatedStyle(() => ({ opacity: part(paintAt(p, clock.value, defi.value).a, 0.6, 1) }));
  const what = test ? 'Test money, no value' : total && total.unit ? 'XLM in this wallet' : 'Total balance';

  return (
    <Animated.View style={[styles.card, { top: p.card, width: p.wide }, card]} testID="home-card">
      <Silver style={{ height: p.high }}>
        {total ? (
          // One stop for TalkBack, in both modes: the sum, and what it is of. Under the eye,
          // because it is wider than the card.
          <Animated.View style={[styles.figure, figure]} accessible accessibilityLabel={`${hidden ? 'The balance is hidden' : `${total.text} ${total.unit}`.trim()}. ${what}`} testID="home-sum">
            <Letters text={hidden ? DOTS : total.text} unit={total.unit} />
          </Animated.View>
        ) : trouble ? (
          <Animated.View style={[styles.failed, failed]}>
            <Press onPress={again} label="Your balance could not be read. Try again" style={styles.again} testID="home-again">
              <Words as="label">Not read just now</Words>
              <View style={styles.line}>
                <Words as="label">Try again</Words>
              </View>
            </Press>
          </Animated.View>
        ) : (
          <Animated.View style={[styles.figure, figure]} pointerEvents="none">
            <Reading testID="home-reading">
              <View style={styles.shape}>
                <Shape width={250} height={96} round={18} />
              </View>
            </Reading>
          </Animated.View>
        )}

        {trouble && total ? (
          <Animated.View style={[styles.words, { width: p.wide - 20 - 66 }, basicWords]}>
            <Press onPress={again} label={`${trouble}. Try again`} style={styles.stale} testID="home-again">
              <Words as="detail" lines={2} style={styles.staleWords}>
                {trouble}. <Text style={styles.under}>Try again</Text>
              </Words>
            </Press>
          </Animated.View>
        ) : (
          // Said with the figure.
          <Animated.View style={[styles.words, { width: p.wide - 20 - 66 }, basicWords]} pointerEvents="none" importantForAccessibility={total ? 'no-hide-descendants' : 'auto'}>
            {test ? <Dot /> : null}
            <Words as="label" lines={1}>
              {what}
            </Words>
          </Animated.View>
        )}
        {test ? (
          <Animated.View style={[styles.tag, defiWords]} importantForAccessibility="no-hide-descendants" pointerEvents="none">
            <Tag>{p.short ? 'Test' : 'Test money'}</Tag>
          </Animated.View>
        ) : null}
        <IconButton icon={hidden ? 'eyeOff' : 'eye'} label={hidden ? 'Show the amounts' : 'Hide the amounts'} onPress={onHide} haptic style={styles.eye} testID="home-eye" />

        <Animated.View style={[styles.buttons, buttons]}>
          <View style={styles.half}>
            <Button label="Send" onPress={onSend} style={styles.button} testID="dashboard-send" />
          </View>
          <View style={styles.half}>
            <Button label="Receive" outline onPress={onReceive} style={styles.button} testID="dashboard-receive" />
          </View>
        </Animated.View>
      </Silver>
    </Animated.View>
  );
}

function Dot() {
  return <View style={[styles.dot, { backgroundColor: useGround().dot }]} />;
}

/** "9,985 XLM" in Anton, 120 high: what is around it makes it smaller. */
function Letters({ text, unit }: { text: string; unit: string }) {
  const { text: colour } = useGround();
  return (
    <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.big, { color: colour }]} testID="home-total">
      {text}
      {unit ? <Text style={styles.unit}> {unit}</Text> : null}
    </Text>
  );
}

const styles = StyleSheet.create({
  card: { position: 'absolute', left: SIDE, borderRadius: CORNER.silver, overflow: 'hidden' },
  words: { position: 'absolute', left: 20, top: 10, height: 48, flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  tag: { position: 'absolute', right: 66, top: 10, height: 48, justifyContent: 'center' },
  eye: { position: 'absolute', right: 12, top: 10 },
  // Wider than any figure, so that it is never cut at the edge before it is made smaller.
  figure: { position: 'absolute', left: 18, top: 0, width: 2400, transformOrigin: 'left top' },
  big: { fontFamily: FACE.anton, fontSize: BIG, lineHeight: BIG_LINE, includeFontPadding: false },
  unit: { fontSize: BIG * UNIT_PART },
  shape: { height: BIG_LINE, justifyContent: 'center' },
  failed: { position: 'absolute', left: 20, top: 0 },
  again: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 },
  line: { borderBottomWidth: 1.5, borderBottomColor: '#0F0F0F' },
  stale: { minHeight: 48, justifyContent: 'center' },
  staleWords: { lineHeight: 19 },
  under: { fontFamily: FACE.interBold, textDecorationLine: 'underline' },
  buttons: { position: 'absolute', left: 20, right: 20, top: 0, flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
  button: { minHeight: 52, height: 52, paddingVertical: 4, paddingHorizontal: 12 },
});
