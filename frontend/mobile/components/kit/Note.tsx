import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { CORNER } from '../../theme/measures';
import { On, useGround, useRolesOf, type GroundName } from './ground';
import { Icon, type IconName } from './Icon';
import { go, useInFront } from './motion';
import { Words } from './Words';

/**
 * A sentence in a box, 22 round. `quiet`: a hint. `good`: it is done. `bad`: it was
 * refused, in the words of whoever refused. TalkBack reads it when it comes.
 */
export function Note({ children, tone = 'quiet', icon, below, style, testID }: { children: ReactNode; tone?: 'quiet' | 'good' | 'bad'; icon?: IconName; /** A link or a button under the sentence. */ below?: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const here = useGround();
  const on: GroundName | null = tone === 'good' ? 'white' : tone === 'bad' ? 'coral' : null;
  const inside = (
    <View testID={testID} style={[styles.note, { backgroundColor: tone === 'good' ? '#FFFFFF' : tone === 'bad' ? '#FF8589' : here.shape }, style]}>
      <View style={styles.row} accessible accessibilityLiveRegion="polite">
        <Icon name={icon ?? (tone === 'good' ? 'check' : tone === 'bad' ? 'close' : 'warning')} weight={tone === 'quiet' ? 1.8 : 2.3} />
        <Words as="label" style={styles.words}>
          {children}
        </Words>
      </View>
      {below}
    </View>
  );
  return on ? <On on={on}>{inside}</On> : inside;
}

// ── A word in passing: "The address is copied." ────────────────────────────

let said: { text: string; at: number } | null = null;
let gone: ReturnType<typeof setTimeout> | undefined;
const heard = new Set<() => void>();
const tell = () => heard.forEach((f) => f());
const listen = (f: () => void) => {
  heard.add(f);
  return () => void heard.delete(f);
};

/** Shows one sentence at the bottom of the screen in front, for 2.6 seconds. For what is done and needs no answer. */
export function sayBriefly(text: string, ms = 2600): void {
  clearTimeout(gone);
  said = { text, at: Date.now() };
  tell();
  gone = setTimeout(() => {
    said = null;
    tell();
  }, ms);
}

/** Every `Screen` has one. A screen without `Screen` draws its own. */
export function Said({ over }: { over: number }) {
  const now = useSyncExternalStore(listen, () => said, () => said);
  const front = useInFront();
  return now && front ? <Passing key={now.at} text={now.text} over={over} /> : null;
}

function Passing({ text, over }: { text: string; over: number }) {
  // The opposite of the page, so that it is seen to lie over it.
  const on = useRolesOf('page').dark ? 'paper' : 'ink';
  const { bg } = useRolesOf(on);
  const calm = useReduceMotion();
  const k = useSharedValue(0);
  useEffect(() => {
    k.value = go(1, 320, calm);
  }, [k, calm]);
  const coming = useAnimatedStyle(() => ({ opacity: k.value, transform: [{ translateY: 20 * (1 - k.value) }] }));
  return (
    <On on={on}>
      <Animated.View pointerEvents="none" accessible accessibilityLiveRegion="polite" style={[styles.passing, { bottom: over, backgroundColor: bg }, coming]}>
        <Words as="label" testID="said" style={styles.plain}>
          {text}
        </Words>
      </Animated.View>
    </On>
  );
}

const styles = StyleSheet.create({
  note: { borderRadius: CORNER.note, paddingHorizontal: 16, paddingVertical: 14, minHeight: 60, justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  words: { flex: 1, fontFamily: 'Inter_400Regular', lineHeight: 22 },
  passing: { position: 'absolute', left: 12, right: 12, borderRadius: 24, paddingHorizontal: 20, paddingVertical: 18, zIndex: 40 },
  plain: { fontFamily: 'Inter_400Regular', lineHeight: 23 },
});
