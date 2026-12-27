import { useLayoutEffect, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedProps, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Line } from 'react-native-svg';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { gold, ink, paper } from '../../theme/grounds';
import { Coin, Icon, Mark, useGround, useMeasures, Words } from '../kit';

const Dashes = Animated.createAnimatedComponent(Line);
const STOP = 52;

/** The way of the money: a computer, Circle, this wallet, and a dashed line that runs, 16 in 700 ms. */
export function Stops() {
  const ground = useGround();
  const calm = useReduceMotion();
  const { width } = useMeasures();
  const run = useSharedValue(0);
  // Before the screen is drawn without it, so that it never runs after it has gone.
  useLayoutEffect(() => {
    if (calm) return;
    run.value = withRepeat(withTiming(-16, { duration: 700, easing: Easing.linear }), -1);
    return () => cancelAnimation(run);
  }, [run, calm]);
  const running = useAnimatedProps(() => ({ strokeDashoffset: run.value }));
  const first = (width - 16) / 6 + 8;
  return (
    <View style={styles.stops}>
      <Svg width={width} height={4} style={styles.line} importantForAccessibility="no-hide-descendants">
        <Dashes animatedProps={running} x1={first} x2={width - first} y1={2} y2={2} stroke={ground.text} strokeWidth={3} strokeDasharray={[8, 8]} />
      </Svg>
      <Stop name="Your computer" detail={'You send it\nfrom there'}>
        <Icon name="computer" size={26} color={paper} />
      </Stop>
      <Stop name="Circle" detail={'Takes it there,\nmakes it here'}>
        <Coin code="USDC" size={30} />
      </Stop>
      <Stop name="This wallet" detail={'Veil pays\nthe Stellar fee'}>
        <Mark size={38} color={gold} />
      </Stop>
    </View>
  );
}

const Stop = ({ name, detail, children }: { name: string; detail: string; children: ReactNode }) => (
  <View style={styles.stop} accessible accessibilityLabel={`${name}. ${detail.replace('\n', ' ')}.`}>
    <View style={styles.round}>{children}</View>
    <Words as="pill" align="center" style={styles.wide}>{name}</Words>
    <Words as="small" muted align="center" style={styles.wide}>{detail}</Words>
  </View>
);

const styles = StyleSheet.create({
  stops: { flexDirection: 'row', paddingTop: 14, paddingBottom: 24, paddingHorizontal: 8 },
  line: { position: 'absolute', left: 0, top: 14 + STOP / 2 - 2 },
  stop: { flex: 1, alignItems: 'center', paddingHorizontal: 2 },
  // As wide as its third: as wide as its words, Android breaks the last one off.
  wide: { alignSelf: 'stretch' },
  round: { width: STOP, height: STOP, borderRadius: STOP / 2, backgroundColor: ink, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
});
