import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { CORNER, TIME } from '../../theme/measures';
import { useGround } from './ground';
import { go, mix } from './motion';
import { Press } from './Press';
import { Words } from './Words';

type Place = { x: number; width: number };

/**
 * A small floating pill: a few words, one chosen, with a thumb that slides to it and
 * a tap in the hand. The words under the thumb change colour exactly at its edge.
 *
 * `at` gives the thumb to somebody else: 0 is the first word, 1 the second. The pill
 * then only draws, and says what was pressed.
 */
export function Pill<T extends string>({
  options,
  value,
  onChange,
  label,
  names,
  fill,
  each,
  at,
  disabled,
  style,
  testID,
}: {
  options: readonly T[];
  /** Null: nothing is chosen yet, and no thumb lies on a word. */
  value: T | null;
  onChange: (next: T) => void;
  /** What is chosen here, for TalkBack: "Long or short". */
  label?: string;
  /** What TalkBack says for a word: { '5x': '5 times' }. */
  names?: Partial<Record<T, string>>;
  /** As wide as what it stands in, all words the same width: 1x to 10x. */
  fill?: boolean;
  /** Every word this wide: 70 for Basic | DeFi. */
  each?: number;
  at?: SharedValue<number>;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const ground = useGround();
  const calm = useReduceMotion();
  const index = value === null ? 0 : Math.max(0, options.indexOf(value));
  const found = useRef<Place[]>([]);
  const [places, setPlaces] = useState<Place[] | null>(null);
  const own = useSharedValue(index);
  const thumbAt = at ?? own;
  const shown = useRef(index);
  useEffect(() => {
    if (shown.current === index) return;
    shown.current = index;
    if (!at) own.value = go(index, TIME.pill, calm);
  }, [index, at, own, calm]);

  const count = options.length;
  const measure = (i: number, place: Place) => {
    found.current[i] = place;
    const all = Array.from({ length: count }, (_, j) => found.current[j]);
    if (all.every(Boolean)) setPlaces(all);
  };

  return (
    <View style={[styles.track, fill && styles.fill, { backgroundColor: ground.pill }, style]} accessibilityRole="tablist" accessibilityLabel={label} testID={testID}>
      {options.map((option, i) => (
        <View
          key={option}
          onLayout={(e) => measure(i, { x: e.nativeEvent.layout.x, width: e.nativeEvent.layout.width })}
          style={[fill && styles.each, each ? { width: each } : null]}
        >
          <Press
            role="tab"
            label={names?.[option] ?? option}
            state={{ selected: option === value }}
            disabled={disabled}
            haptic={option !== value}
            sink={1}
            hitSlop={{ top: 8, bottom: 8 }}
            onPress={() => {
              if (option !== value || at) onChange(option);
            }}
            testID={testID ? `${testID}-${option}` : undefined}
            style={[styles.word, (fill || !!each) && styles.tight]}
          >
            <Words as="pill" lines={1} muted>
              {option}
            </Words>
          </Press>
        </View>
      ))}
      {places && value !== null ? <Thumb places={places} at={thumbAt} options={options} /> : null}
    </View>
  );
}

/** Made when the places are known, so its very first drawing already has its width. */
function Thumb({ places, at, options }: { places: Place[]; at: SharedValue<number>; options: readonly string[] }) {
  const ground = useGround();
  const box = (x: number) => {
    'worklet';
    const last = places.length - 1;
    const from = Math.min(last, Math.max(0, Math.floor(x)));
    const to = Math.min(last, from + 1);
    const k = Math.min(1, Math.max(0, x - from));
    return { x: mix(places[from].x, places[to].x, k), width: mix(places[from].width, places[to].width, k) };
  };
  const thumb = useAnimatedStyle(() => {
    const { x, width } = box(at.value);
    return { width, transform: [{ translateX: x }] };
  });
  const under = useAnimatedStyle(() => ({ transform: [{ translateX: -box(at.value).x }] }));
  return (
    <Animated.View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={[styles.thumb, { backgroundColor: ground.thumb }, thumb]} testID="pill-thumb">
      <Animated.View style={[styles.under, under]}>
        {options.map((option, i) => (
          <View key={option} style={[styles.copy, { left: places[i].x, width: places[i].width }]}>
            <Words as="pill" lines={1} color={ground.onThumb}>
              {option}
            </Words>
          </View>
        ))}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', alignSelf: 'flex-start', padding: 4, borderRadius: CORNER.pill },
  fill: { alignSelf: 'stretch' },
  each: { flex: 1 },
  word: { minHeight: 40, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  tight: { paddingHorizontal: 0 },
  thumb: { position: 'absolute', left: 0, top: 4, bottom: 4, borderRadius: CORNER.pill, overflow: 'hidden' },
  under: { position: 'absolute', left: 0, top: 0, bottom: 0 },
  copy: { position: 'absolute', top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
});
