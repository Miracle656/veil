import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';

import { FACE } from '../../theme/type';
import { Mark } from '../kit/Icon';
import { part } from '../kit/motion';
import { useMeasures } from '../kit/useMeasures';
import { Words } from '../kit/Words';
import { rise, RISE_MS } from './clocks';

/** The mark at the top left of Home, the cover and the welcome: 26, at x 16. */
export const CORNER_MARK = 26;
export const TOP_ROW = 60;
/** The silver card stands this far below the status bar. */
export const UNDER_TOP_ROW = 66;
export const cornerMarkTop = (status: number) => status + (TOP_ROW - CORNER_MARK) / 2;
export const silverHigh = ({ small, narrow }: { small: boolean; narrow: boolean }) => (small ? (narrow ? 244 : 280) : 336);

/**
 * "Veil" and what stands at its right, from the clock down. While the app opens, the
 * mark of the opening is on its way here, so this one waits for it.
 */
export function TopRow({ right }: { right?: ReactNode }) {
  const { top } = useMeasures();
  const mark = useAnimatedStyle(() => ({ opacity: rise.value >= 460 || rise.value >= RISE_MS ? 1 : 0 }));
  const words = useAnimatedStyle(() => ({ opacity: part(rise.value, 300, 460) }));
  return (
    <View style={[styles.row, { marginTop: top }]}>
      <Animated.View style={mark}>
        <Mark size={CORNER_MARK} />
      </Animated.View>
      <Animated.View style={[styles.words, words]}>
        <Words style={styles.name} maxFontSizeMultiplier={1}>
          Veil
        </Words>
        {right}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { height: TOP_ROW, paddingLeft: 16, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 8 },
  words: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  name: { fontFamily: FACE.lora, fontSize: 21, lineHeight: 27, letterSpacing: 0 },
});
