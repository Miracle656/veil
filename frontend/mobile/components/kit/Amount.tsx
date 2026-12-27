import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { BLOCK_SIDE, TARGET } from '../../theme/measures';
import { FACE } from '../../theme/type';
import { useGround } from './ground';
import { useMeasures } from './useMeasures';
import { fitAnton } from './Words';

const UNIT = 20;
/** What the line of an amount takes, for each dp of its letters. */
const LINE = 1.08;

/**
 * How large the amount above number keys is: as large as leaves `rest` for all else that has to be seen, the keys
 * and the button too. Where that would be less than 56 it is `short`: a row of 48 goes once something is typed.
 */
export function amountRoom(between: number, rest: number, most: number): { size: number; short: boolean } {
  const fits = (room: number) => Math.floor(room / LINE);
  const size = fits(between - rest);
  if (size >= 56) return { size: Math.min(most, size), short: false };
  return { size: Math.min(72, Math.max(48, fits(between - rest + TARGET))), short: true };
}

/**
 * The amount as it is typed on the `Keypad`: Anton 152 [88], a caret behind it, and
 * its unit. It gets smaller only to fit, and its line never changes height.
 */
export function Amount({ children, unit, size, testID }: { children: string; unit: string; /** Left out: as in Send. */ size?: number; testID?: string }) {
  const ground = useGround();
  const calm = useReduceMotion();
  const { width, roomy, text } = useMeasures();
  const most = size ?? (roomy ? 152 : 88);
  const shown = children || '0';
  const fits = fitAnton(shown, most, width - 2 * BLOCK_SIDE, unit.length * UNIT * text * 0.72 + 30);
  const foot = fits * 0.146;
  return (
    <View
      accessible
      accessibilityLabel={`Amount: ${shown} ${unit}`}
      accessibilityLiveRegion="polite"
      style={[styles.row, { height: Math.ceil(most * 1.14), marginBottom: -Math.round(most * 0.06) }]}
      testID={testID}
    >
      <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.anton, { fontSize: fits, lineHeight: Math.ceil(fits * 1.14), color: children ? ground.text : ground.muted }]}>
        {shown}
      </Text>
      <Caret still={calm} height={fits * 0.7} foot={foot} color={ground.text} />
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.unit, { marginBottom: Math.max(0, foot - UNIT * 0.236 * text), color: ground.text }]}>
        {unit}
      </Text>
    </View>
  );
}

/** Half a second there, half a second not. With reduced motion it stands. */
export function Caret({ still, height, foot, color }: { still: boolean; height: number; foot: number; color: string }) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (still) return setOn(true);
    const timer = setInterval(() => setOn((was) => !was), 550);
    return () => clearInterval(timer);
  }, [still]);
  return <View style={[styles.caret, { height, marginBottom: foot, backgroundColor: color, opacity: on ? 1 : 0 }]} />;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-end' },
  anton: { fontFamily: FACE.anton, includeFontPadding: false },
  caret: { width: 3, marginLeft: 8, marginRight: 10 },
  unit: { fontFamily: FACE.interBold, fontSize: UNIT, lineHeight: UNIT * 1.2, includeFontPadding: false },
});
