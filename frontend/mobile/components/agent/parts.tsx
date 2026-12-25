import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { FACE } from '../../theme/type';
import { Figure, Icon, IconButton, go, useGround, useMeasures, Words, type IconName } from '../kit';

export const shopIcon = (name: string): IconName => ({ Cafe: 'cup', Bookshop: 'book', Market: 'basket' } as Record<string, IconName>)[name] ?? 'name';

/** As few rows as look right: one up to five, then two or three. */
export function rowsOf(limit: number): number[][] {
  const each = limit <= 5 ? limit : limit <= 10 ? Math.ceil(limit / 2) : 5;
  const all = Array.from({ length: limit }, (_, i) => i);
  return Array.from({ length: Math.ceil(limit / each) }, (_, r) => all.slice(r * each, (r + 1) * each).concat(Array(Math.max(0, each - (limit - r * each))).fill(-1)));
}

/** The day's limit as boxes of 1 XLM; a spent one is ink with a tick. A picture of the figure above it, so TalkBack passes over it. */
export function Boxes({ limit, spent }: { limit: number; spent: number }) {
  const { small } = useMeasures();
  const rows = rowsOf(Math.max(1, Math.round(limit)));
  const high = rows.length > 1 ? 44 : small ? 56 : 72;
  return (
    <View style={styles.boxes} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {rows.map((row, r) => (
        <View key={r} style={styles.across}>
          {row.map((i, at) => (i < 0 ? <View key={`none-${at}`} style={styles.box} /> : <Box key={i} high={high} spent={i < Math.floor(spent + 1e-7)} />))}
        </View>
      ))}
    </View>
  );
}

function Box({ high, spent }: { high: number; spent: boolean }) {
  const ground = useGround();
  const calm = useReduceMotion();
  const k = useSharedValue(spent ? 1 : 0);
  useEffect(() => {
    k.value = go(spent ? 1 : 0, 320, calm);
  }, [spent, calm, k]);
  const fill = useAnimatedStyle(() => ({ opacity: k.value }));
  return (
    <View style={[styles.box, styles.edge, { height: high, borderColor: ground.outline }]}>
      <Words style={{ fontFamily: FACE.anton, fontSize: high > 50 ? 28 : 20, lineHeight: high > 50 ? 34 : 25 }} maxFontSizeMultiplier={1} muted>
        1
      </Words>
      <Animated.View testID={spent ? 'box-spent' : 'box-left'} style={[styles.fill, { backgroundColor: ground.text }, fill]}>
        <Icon name="check" size={high > 50 ? 26 : 20} weight={2.6} color={ground.bg} />
      </Animated.View>
    </View>
  );
}

/** "4 XLM" with − and +, one at a time. */
export function HowMuch({ value, most, onChange, disabled }: { value: number; most: number; onChange: (next: number) => void; disabled?: boolean }) {
  const { small } = useMeasures();
  return (
    <View style={styles.put}>
      <View style={styles.grow}>
        <Figure size={small ? 72 : 88} unit="XLM" live testID="limit">
          {String(value)}
        </Figure>
      </View>
      <IconButton icon="minus" label="Less" ring haptic disabled={disabled || value <= 1} onPress={() => onChange(value - 1)} testID="limit-less" />
      <IconButton icon="plus" label="More" ring haptic disabled={disabled || value >= most} onPress={() => onChange(value + 1)} testID="limit-more" />
    </View>
  );
}

const styles = StyleSheet.create({
  boxes: { gap: 8 },
  across: { flexDirection: 'row', gap: 8 },
  box: { flex: 1 },
  edge: { borderRadius: 18, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  // Over its edge too, so a spent box is ink to the rim.
  fill: { borderRadius: 18, position: 'absolute', left: -1.5, right: -1.5, top: -1.5, bottom: -1.5, alignItems: 'center', justifyContent: 'center' },
  put: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  grow: { flex: 1 },
});
