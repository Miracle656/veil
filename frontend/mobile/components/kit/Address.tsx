import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { ink } from '../../theme/grounds';
import { BLOCK_SIDE, CORNER } from '../../theme/measures';
import { Press } from './Press';
import { useMeasures } from './useMeasures';
import { Words } from './Words';

/** An address in groups of four. */
export const groups = (address: string): string[] => address.match(/.{1,4}/g) ?? [];

/** Between two groups, at least. */
const GAP = 6;
/**
 * As few lines as fit, all of one length: 7 and 7 for G…, 9 and 9 for M…, 6 where that
 * is too wide. The letters give way by a tenth when that saves a line, and no more.
 */
export function columnsFor(count: number, group: number, room: number): { columns: number; shrink: number } {
  for (let rows = 1; rows <= count; rows++) {
    const columns = Math.ceil(count / rows);
    const shrink = Math.min(1, (room - (columns - 1) * GAP) / columns / group);
    if (shrink >= 0.9) return { columns, shrink };
  }
  return { columns: 1, shrink: 1 };
}

/** GAFC…K6HI, for one line. */
export const short = (address: string): string => (address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address);

/** A whole address, to compare by eye: groups of four, in columns. TalkBack says its two ends, not 69 letters. */
export function Address({ children, size, room, label = 'Address', style, testID }: { children: string; size?: number; /** The width it may take. Left out: a block's. */ room?: number; label?: string; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { width, narrow, text } = useMeasures();
  const letters = narrow ? Math.min(size ?? 16, 16) : (size ?? 17);
  const all = groups(children);
  // Inconsolata: every letter is half as wide as the type is high, and a little air.
  const whole = 4 * (letters * text * 0.5 + 0.2);
  const { columns, shrink } = columnsFor(all.length, whole, room ?? width - 2 * BLOCK_SIDE);
  const group = Math.floor(whole * shrink);
  const fits = letters * shrink;
  const rows = Array.from({ length: Math.ceil(all.length / columns) }, (_, r) => Array.from({ length: columns }, (_c, c) => all[r * columns + c] ?? ''));
  return (
    <View accessible accessibilityLabel={`${label}, starts with ${children.slice(0, 4).split('').join(' ')}, ends with ${children.slice(-4).split('').join(' ')}`} style={style} testID={testID}>
      {rows.map((row, r) => (
        <View key={r} style={styles.row}>
          {/* The least width, never the most: four letters are never cut. */}
          {row.map((four, c) => (
            <Words key={c} as="address" lines={1} align="center" style={{ fontSize: fits, lineHeight: fits * 1.48, minWidth: group }}>
              {four}
            </Words>
          ))}
        </View>
      ))}
    </View>
  );
}

/** A code to scan: ink on white, whatever it stands on. `size` is the white square. With `onPress` it can be made large. */
export function Code({ children, size, label = 'QR code of your address', onPress, style, testID }: { children: string; size?: number; label?: string; onPress?: () => void; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { small } = useMeasures();
  const side = size ?? (small ? 256 : 324);
  const edge = Math.round(side * 0.0625);
  const code = <QRCode value={children} size={side - 2 * edge} color={ink} backgroundColor="#FFFFFF" ecl="M" />;
  const shape = [styles.code, { width: side, height: side, borderRadius: Math.min(CORNER.code, side * 0.11) }, style];
  return onPress ? (
    <Press onPress={onPress} label={label} hint="Shows it large" style={shape} testID={testID}>
      {code}
    </Press>
  ) : (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={shape} testID={testID}>
      {code}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  code: { backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
});
