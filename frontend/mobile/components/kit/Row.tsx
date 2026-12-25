import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useGround } from './ground';
import { Icon, type IconName } from './Icon';
import { Press } from './Press';
import { Figure, Words } from './Words';

/**
 * A row: what stands left (a coin, an icon), a name with a line under it, and what
 * stands right (a sum in Anton, a word, anything). 68 high, a hairline above all but
 * the first. With `onPress` the whole row is one button and an arrow shows.
 */
export function Row({
  name,
  detail,
  left,
  sum,
  unit,
  gain,
  right,
  first,
  onPress,
  arrow = !!onPress,
  high = 68,
  label,
  style,
  testID,
}: {
  name: string;
  detail?: string;
  left?: ReactNode;
  /** A sum that was read. "+5", "4.00". */
  sum?: string;
  unit?: string;
  /** Money that came in: the sum is teal. */
  gain?: boolean;
  right?: ReactNode;
  first?: boolean;
  onPress?: () => void;
  arrow?: boolean;
  high?: number;
  /** What TalkBack says instead of name, detail and sum. */
  label?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const ground = useGround();
  const inside = (
    <>
      {left}
      <View style={styles.middle}>
        <Words as="name">{name}</Words>
        {detail ? (
          <Words as="detail" muted style={styles.detail}>
            {detail}
          </Words>
        ) : null}
      </View>
      {sum ? <Figure silent={!right} size={26} room={150} unit={unit} unitSize={14} align="right" color={gain ? ground.up : undefined} style={styles.sum}>{sum}</Figure> : null}
      {right}
      {arrow ? <Icon name="go" size={20} /> : null}
    </>
  );
  const shape = [styles.row, { minHeight: high }, !first && { borderTopWidth: 1, borderTopColor: ground.line }, style];
  const spoken = label ?? [name, detail, [sum, unit].filter(Boolean).join(' ')].filter(Boolean).join('. ');
  if (onPress) {
    return (
      <Press onPress={onPress} label={spoken} style={shape} testID={testID}>
        {inside}
      </Press>
    );
  }
  // One stop for TalkBack, unless something at the right can be pressed.
  return (
    <View style={shape} accessible={!right} accessibilityLabel={right ? undefined : spoken} testID={testID}>
      {inside}
    </View>
  );
}

/** A word left, its answer right: "Network fee", "0.00001 XLM". 48 high. With `onPress` it opens more. */
export function Line({ name, value, first, onPress, icon, mono, style, testID }: { name: string; value: string; first?: boolean; onPress?: () => void; icon?: IconName; /** The value in the type of addresses. */ mono?: boolean; style?: StyleProp<ViewStyle>; testID?: string }) {
  const ground = useGround();
  const shape = [styles.line, !first && { borderTopWidth: 1, borderTopColor: ground.line }, style];
  const inside = (
    <>
      {/* A short name is not broken either: "When". */}
      <View style={[styles.left, name.length <= 14 && styles.whole]}>
        {icon ? <Icon name={icon} size={18} weight={2} /> : null}
        <Words as="label" muted style={styles.plain}>
          {name}
        </Words>
      </View>
      {/* A figure is not broken in two: the words before it give way. */}
      <View style={[styles.value, value.length > 16 && styles.give]}>
        <Words as={mono ? 'address' : 'label'} num align="right" style={styles.give}>
          {value}
        </Words>
        {onPress ? <Icon name="go" size={16} weight={2} /> : null}
      </View>
    </>
  );
  return onPress ? (
    <Press onPress={onPress} label={`${name}: ${value}`} style={shape} testID={testID}>
      {inside}
    </Press>
  ) : (
    <View accessible accessibilityLabel={`${name}: ${value}`} style={shape} testID={testID}>
      {inside}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 },
  middle: { flex: 1, minWidth: 0 },
  detail: { lineHeight: 20 },
  sum: { alignSelf: 'center', width: 'auto', flexShrink: 0 },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, minHeight: 48, paddingVertical: 8 },
  left: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  plain: { fontFamily: 'Inter_400Regular', flexShrink: 1 },
  value: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  give: { flexShrink: 1 },
  whole: { flexShrink: 0 },
});
