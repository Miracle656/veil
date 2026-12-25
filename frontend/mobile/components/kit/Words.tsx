import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from 'react-native';

import { useNetwork } from '../../hooks/useNetwork';
import { FACE, SMALLER, TYPE, antonWidth, type TypeName } from '../../theme/type';
import { BLOCK_SIDE } from '../../theme/measures';
import { useGround } from './ground';
import { useMeasures, type Measures } from './useMeasures';

export type WordsProps = {
  as?: TypeName;
  children: ReactNode;
  /** The quieter colour of this ground. */
  muted?: boolean;
  color?: string;
  align?: 'left' | 'center' | 'right';
  /** Digits of one width, for figures that change in place. */
  num?: boolean;
  /** At most this many lines, then an ellipsis. */
  lines?: number;
  /** Read as a heading by TalkBack. `title`, `place`, `shout` and `heading` are already. */
  header?: boolean;
  /** TalkBack reads it at once when it changes. */
  live?: boolean;
  label?: string;
  style?: StyleProp<TextStyle>;
  testID?: string;
  ref?: Ref<Text>;
} & Pick<TextProps, 'adjustsFontSizeToFit' | 'minimumFontScale' | 'importantForAccessibility' | 'selectable' | 'maxFontSizeMultiplier'>;

/** The size and line of a type on this phone. */
export function typeOf(as: TypeName, { small, narrow }: Pick<Measures, 'small' | 'narrow'>): TextStyle {
  const { style } = TYPE[as];
  const other = (small ? SMALLER.small[as] : undefined) ?? (narrow ? SMALLER.narrow[as] : undefined);
  return other ? { ...style, fontSize: other[0], lineHeight: other[1] } : style;
}

const HEADERS: TypeName[] = ['title', 'place', 'shout', 'heading'];

/** All text of the app. It takes its colour from what it stands on. */
export function Words({ as = 'body', children, muted, color, align, num, lines, header, live, label, style, ref, maxFontSizeMultiplier, ...rest }: WordsProps) {
  const ground = useGround();
  const measures = useMeasures();
  return (
    <Text
      ref={ref}
      {...rest}
      maxFontSizeMultiplier={maxFontSizeMultiplier ?? TYPE[as].most}
      numberOfLines={lines}
      accessibilityRole={header ?? HEADERS.includes(as) ? 'header' : undefined}
      accessibilityLiveRegion={live ? 'polite' : undefined}
      accessibilityLabel={label}
      style={[typeOf(as, measures), { color: color ?? (muted ? ground.muted : ground.text) }, align && { textAlign: align }, num && styles.num, style]}
    >
      {children}
    </Text>
  );
}

/** The largest size, no larger than `size`, at which `text` fits into `room`. */
export function fitAnton(text: string, size: number, room: number, unit = 0): number {
  const wide = antonWidth(text) * size + unit;
  if (wide <= room || wide <= 0) return size;
  // The unit beside it keeps its size, so only what is left is shared out.
  return Math.max(12, Math.floor(((room - unit) / antonWidth(text)) * 0.985));
}

/**
 * A figure in Anton on one line. It is as large as `size` and gets smaller only to
 * fit, worked out from the widths of the letters before it is drawn. It is never cut.
 * Give it only what was read: for a figure that was not, draw nothing.
 */
export function Figure({
  children,
  size,
  unit,
  unitSize = 20,
  room,
  color,
  align = 'left',
  label,
  live,
  silent,
  style,
  testID,
}: {
  children: string;
  size: number;
  /** "XLM", in Inter beside the figure. */
  unit?: string;
  unitSize?: number;
  /** The width it may take. Left out: the width of what it stands in. */
  room?: number;
  color?: string;
  align?: 'left' | 'center' | 'right';
  label?: string;
  live?: boolean;
  /** Part of something that says it already: TalkBack passes over it. */
  silent?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const ground = useGround();
  const { width, text: scale } = useMeasures();
  const box = useRef<View>(null);
  const [measured, setMeasured] = useState<number | null>(null);
  // Before the first frame is shown, so it is never seen at another size.
  useLayoutEffect(() => {
    if (room === undefined) box.current?.measure?.((_x, _y, w) => w > 0 && setMeasured(w));
  }, [room]);
  const free = room ?? measured ?? width - 2 * BLOCK_SIDE;
  const gap = unit ? Math.max(6, size * 0.08) : 0;
  const beside = unit ? unit.length * unitSize * scale * 0.72 + gap : 0;
  const fits = fitAnton(children, size, free, beside);
  const tone = color ?? ground.text;
  return (
    <View
      ref={box}
      onLayout={room === undefined ? (e) => setMeasured(e.nativeEvent.layout.width) : undefined}
      accessible={!silent}
      importantForAccessibility={silent ? 'no-hide-descendants' : 'auto'}
      accessibilityLabel={label ?? (unit ? `${children} ${unit}` : children)}
      accessibilityLiveRegion={live ? 'polite' : undefined}
      testID={testID}
      style={[styles.figure, align !== 'left' && { justifyContent: align === 'center' ? 'center' : 'flex-end' }, style]}
    >
      <Text numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.anton, { fontSize: fits, lineHeight: Math.ceil(fits * 1.14), color: tone }]}>
        {children}
      </Text>
      {unit ? (
        // Its feet stand where the figure's feet stand.
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.3}
          style={[styles.unit, { fontSize: unitSize, lineHeight: unitSize * 1.2, marginLeft: gap, marginBottom: Math.max(0, fits * 0.146 - unitSize * 0.236 * scale), color: tone }]}
        >
          {unit}
        </Text>
      ) : null}
    </View>
  );
}

/** "Test money", on every screen where money is seen on the test network. Real money has no tag. */
export function Tag({ children }: { children?: string }) {
  const ground = useGround();
  const { networkName } = useNetwork();
  if (!children && networkName === 'mainnet') return null;
  return (
    <View style={styles.tag}>
      <View style={[styles.dot, { backgroundColor: ground.dot }]} />
      <Words as="tag" lines={1}>
        {children ?? 'Test money'}
      </Words>
    </View>
  );
}

export function Hairline({ style }: { style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.hairline, { backgroundColor: useGround().line }, style]} />;
}

const styles = StyleSheet.create({
  num: { fontVariant: ['tabular-nums'] },
  figure: { flexDirection: 'row', alignItems: 'flex-end', alignSelf: 'stretch' },
  anton: { fontFamily: FACE.anton, includeFontPadding: false },
  unit: { fontFamily: FACE.interBold, includeFontPadding: false },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingLeft: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  hairline: { height: 1, alignSelf: 'stretch' },
});
