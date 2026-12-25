import { useEffect } from 'react';
import Animated, { Easing, useAnimatedProps, useSharedValue, withTiming, ReduceMotion, type SharedValue } from 'react-native-reanimated';
import Svg, { Ellipse, G, Path, Rect } from 'react-native-svg';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { easeOut } from './motion';

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedG = Animated.createAnimatedComponent(G);

const LEAF = 'M0 0C6-9 19-13 30-7C22 1 11 5 0 0Z';
const VEIN = 'M3-1C11-5 19-7 26-7';
const FOOT = 102;
/** Where the stem ends: a seed, then two, four and six leaves. */
const TOPS = [82, 66, 50, 38];
/** Height on the stem, side, size, and from which stage it is there. */
const LEAVES: readonly [number, number, number, number][] = [
  [90, -1, 0.62, 1],
  [88, 1, 0.62, 1],
  [74, -1, 0.86, 2],
  [71, 1, 0.86, 2],
  [58, -1, 1, 3],
  [55, 1, 1, 3],
];
/** The stem takes 900 ms; the leaves 600 each, 120 apart, after 320. */
const LAST = 320 + 6 * 120 + 600;

export type Stage = 0 | 1 | 2 | 3;

/** What a plant is worth looking at: nothing lent is a seed. */
export const stageFor = (dollars: number): Stage => (dollars >= 4 ? 3 : dollars >= 2 ? 2 : dollars > 0 ? 1 : 0);

/** The plant of Yield. It grows once, from the moment it is there; `grow={false}`: it stands grown. */
export function Plant({ height, stage = 3, grow = true }: { height: number; stage?: Stage; grow?: boolean }) {
  const calm = useReduceMotion();
  const clock = useSharedValue(grow && !calm ? 0 : LAST);
  useEffect(() => {
    if (!grow || calm) {
      clock.value = LAST;
      return;
    }
    clock.value = 0;
    clock.value = withTiming(LAST, { duration: LAST, easing: Easing.linear, reduceMotion: ReduceMotion.Never });
  }, [grow, calm, stage, clock]);

  const top = TOPS[stage];
  const rise = FOOT - top;
  const long = (104 - top) * 1.02;
  const stem = useAnimatedProps(() => ({ strokeDashoffset: long * (1 - easeOut(clock.value / 900)) }));
  // Room for the leaf at the top: with four leaves it stands higher than with two.
  const [from, tall] = [[40, 108], [40, 108], [32, 116], [16, 132]][stage];
  const leaves = LEAVES.filter((leaf) => stage >= leaf[3]);
  return (
    <Svg height={height} width={(height * 80) / tall} viewBox={`20 ${from} 80 ${tall}`} importantForAccessibility="no-hide-descendants">
      <Ellipse cx={60} cy={102} rx={30} ry={3.4} fill="#4A3527" />
      <AnimatedPath
        animatedProps={stem}
        d={`M60 104C60 ${FOOT - rise * 0.45} 57 ${top + rise * 0.4} 60 ${top}`}
        fill="none"
        stroke="#06484F"
        strokeWidth={4}
        strokeLinecap="round"
        strokeDasharray={[long, long]}
      />
      {leaves.map(([y, side, size], i) => (
        <Leaf key={y} clock={clock} i={i} y={y} sx={side * size} sy={size} turn={-28} fill={side < 0 ? '#0A3F45' : '#06545C'} vein />
      ))}
      <Leaf clock={clock} i={leaves.length} y={top} sx={0.5} sy={0.5} turn={-90} fill="#06545C" />
      <Path d="M34 112H86L80 146H40Z" fill="#FDDA24" />
      <Rect x={28} y={102} width={64} height={12} rx={3} fill="#E5C215" />
    </Svg>
  );
}

function Leaf({ clock, i, y, sx, sy, turn, fill, vein }: { clock: SharedValue<number>; i: number; y: number; sx: number; sy: number; turn: number; fill: string; vein?: boolean }) {
  const cos = Math.cos((turn * Math.PI) / 180);
  const sin = Math.sin((turn * Math.PI) / 180);
  // Placed on the stem, turned, and as large as it has grown: one matrix.
  const place = (k: number) => {
    'worklet';
    return [sx * cos * k, sy * sin * k, -sx * sin * k, sy * cos * k, 60, y];
  };
  const growing = useAnimatedProps(() => ({ matrix: place(Math.max(0.001, easeOut((clock.value - 320 - i * 120) / 600))) }) as object);
  return (
    <AnimatedG animatedProps={growing}>
      <Path d={LEAF} fill={fill} />
      {vein ? <Path d={VEIN} fill="none" stroke="rgba(246,247,248,0.5)" strokeWidth={1.3} /> : null}
    </AnimatedG>
  );
}
