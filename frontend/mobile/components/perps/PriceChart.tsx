import { memo, useEffect, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { Figure, Shape, Words, go, useRolesOf } from '../kit';
import { MARKET_ROW, type Picture } from './picture';

/*
 * The picture of a market. It is drawn twice, ink on gold and gold on ink, and an
 * edge decides which of the two is seen where: so the line, the price and the
 * leverage are cut exactly where the money is gone. Only the edge moves, on the UI
 * thread; nothing is drawn again for it.
 */

export type ChartWords = {
  /** "$0.12061". Null: not read, or no price. */
  price: string | null;
  /** "+6.16% in 24 hours". */
  change: string | null;
  /** "Last 2 days". */
  since: string;
  /** "48.8%", when the edge is further away than this reaches. */
  away: string | null;
  /** Instead of the price, when there is none. */
  none: string | null;
  /** "5x". */
  leverage: string;
};

type Drawing = { at: Picture; words: ChartWords; width: number; height: number; small: boolean; long: boolean; reading: boolean };
/** `there`: the line was read a moment ago, so it stands in the first frame and is not drawn. */
type Opening = { there?: boolean };

/** The line draws itself once, from the left. */
const DRAW = 1500;
/** The edge finds its place. */
const MOVE = 420;

export function PriceChart({ there = false, ...drawing }: Drawing & Opening) {
  const calm = useReduceMotion();
  const { at, long, height, width } = drawing;
  const has = at.path !== '';
  const drawn = useSharedValue(has && there ? 1 : 0);
  useEffect(() => {
    drawn.value = has ? go(1, DRAW, calm, Easing.inOut(Easing.quad)) : 0;
  }, [has, calm, drawn]);
  if (width === 0 || height === 0) return null;
  const line = (children: ReactNode) => (
    <Drawn width={width} drawn={drawn}>
      {children}
    </Drawn>
  );
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Layer {...drawing} on="gold" line={line} />
      <Ink key={long ? 'long' : 'short'} long={long} edge={at.edge} height={height} line={!at.far && at.edge > MARKET_ROW && at.edge < height} calm={calm}>
        <Layer {...drawing} on="ink" line={line} />
      </Ink>
    </View>
  );
}

/** Everything where the money is gone: below the edge for a long, above it for a short. */
function Ink({ long, edge, height, line, calm, children }: { long: boolean; edge: number; height: number; line: boolean; calm: boolean; children: ReactNode }) {
  const ink = useRolesOf('ink');
  const coral = useRolesOf('coral');
  const y = useSharedValue(edge);
  useEffect(() => {
    y.value = go(edge, MOVE, calm);
  }, [edge, calm, y]);
  const outer = useAnimatedStyle(() => ({ transform: [{ translateY: long ? y.value : y.value - height }] }));
  const inner = useAnimatedStyle(() => ({ transform: [{ translateY: long ? -y.value : height - y.value }] }));
  return (
    <Animated.View style={[styles.clip, { height, backgroundColor: ink.bg }, outer]}>
      <Animated.View style={[{ height }, inner]}>{children}</Animated.View>
      {line ? <View style={[styles.edge, long ? styles.first : styles.last, { backgroundColor: coral.bg }]} /> : null}
    </Animated.View>
  );
}

function Drawn({ width, drawn, children }: { width: number; drawn: { value: number }; children: ReactNode }) {
  const outer = useAnimatedStyle(() => ({ transform: [{ translateX: (drawn.value - 1) * width }] }));
  const inner = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - drawn.value) * width }] }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.cut, outer]}>
      <Animated.View style={[StyleSheet.absoluteFill, inner]}>{children}</Animated.View>
    </Animated.View>
  );
}

const Layer = memo(function Layer({ at, words, width, height, small, long, reading, on, line }: Drawing & { on: 'gold' | 'ink'; line: (children: ReactNode) => ReactNode }) {
  const gold = useRolesOf('gold').bg;
  const ink = useRolesOf('ink').bg;
  const color = on === 'gold' ? ink : gold;
  const under = on === 'gold' ? gold : ink;
  const size = at.figure.size / 1.02;
  const inWhen = small && !long && !!words.change;
  return (
    <>
      {at.path
        ? line(
            <>
              <Svg width={width} height={height}>
                <Path d={at.path} stroke={color} strokeWidth={4.5} strokeLinejoin="round" strokeLinecap="round" fill="none" />
              </Svg>
              {/* The end of the line: it comes with it, and is never there alone. */}
              {at.dot ? (
                <View style={[styles.dot, { left: at.x1 - 8, top: at.y0 - 8, backgroundColor: color }]}>
                  <View style={[styles.hole, { backgroundColor: under }]} />
                </View>
              ) : null}
            </>,
          )
        : null}
      {/* The capitals of Anton begin 12% under the top of this line. */}
      <Words as="strip" lines={1} color={color} style={[styles.leverage, { top: at.figure.top - size * 0.06, fontSize: size, lineHeight: size * 1.14 }]}>
        {words.leverage}
      </Words>
      <View style={[styles.price, small && styles.beside, { top: at.label }]}>
        {words.price ? (
          <Figure silent size={32} room={200} align="right" color={color} style={styles.own}>
            {words.price}
          </Figure>
        ) : reading ? (
          <Shape width={132} height={30} />
        ) : words.none ? (
          <Words as="label" color={color} align="right">
            {words.none}
          </Words>
        ) : null}
        {words.change && !inWhen ? (
          <Words as="small" color={color} style={styles.bold} lines={1}>
            {words.change}
          </Words>
        ) : null}
      </View>
      {at.path ? (
        <Words as="small" color={color} align="right" lines={1} style={[styles.bold, styles.since, { top: at.since }]}>
          {inWhen ? `${words.since}, ${words.change}` : words.since}
        </Words>
      ) : null}
      {at.far && words.away ? (
        <Words as="label" color={color} align="right" style={[styles.since, { top: at.away }]}>
          {long ? `${words.away} lower, far\nbelow this chart ↓` : `↑ ${words.away} higher, far\nabove this chart`}
        </Words>
      ) : null}
    </>
  );
});

const styles = StyleSheet.create({
  clip: { position: 'absolute', left: 0, right: 0, top: 0, overflow: 'hidden' },
  cut: { overflow: 'hidden' },
  edge: { position: 'absolute', left: 0, right: 0, height: 4 },
  first: { top: 0 },
  last: { bottom: 0 },
  dot: { position: 'absolute', width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  hole: { width: 7, height: 7, borderRadius: 3.5 },
  leverage: { position: 'absolute', left: 14 },
  price: { position: 'absolute', right: 16, alignItems: 'flex-end' },
  beside: { flexDirection: 'row-reverse', alignItems: 'baseline', gap: 10 },
  own: { alignSelf: 'auto' },
  bold: { fontFamily: 'Inter_600SemiBold' },
  since: { position: 'absolute', right: 16 },
});
