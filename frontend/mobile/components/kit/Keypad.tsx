import { useLayoutEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';

import { FACE } from '../../theme/type';
import { useGround } from './ground';
import { Icon } from './Icon';
import { Press } from './Press';
import { useMeasures } from './useMeasures';
import { Words } from './Words';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'delete'] as const;
export type Key = (typeof KEYS)[number];

/** What a typed amount is after `key`. Text in, text out; at most `decimals` after the point. */
export function typed(amount: string, key: Key, decimals = 7): string {
  if (key === 'delete') return amount.slice(0, -1);
  if (key === '.') return amount.includes('.') || decimals === 0 ? amount : `${amount || '0'}.`;
  const [whole, after] = amount.split('.');
  if (after !== undefined) return after.length >= decimals ? amount : amount + key;
  if (whole === '0') return key;
  return whole.length >= 12 ? amount : amount + key;
}

/** Ten digits, a point and delete, in the lower half where the thumb is. Holding delete empties it. */
export function Keypad({ value, onChange, decimals = 7, disabled }: { value: string; onChange: (next: string) => void; decimals?: number; disabled?: boolean }) {
  const ground = useGround();
  const { small, roomy } = useMeasures();
  // Two fingers can be faster than the screen: a key goes on from what the last one made, drawn or not.
  const now = useRef(value);
  useLayoutEffect(() => {
    now.current = value;
  }, [value]);
  const say = (next: string) => {
    now.current = next;
    onChange(next);
  };
  return (
    <View style={styles.keys}>
      {KEYS.map((key) => key === '.' && decimals === 0 ? (
        // Whole numbers only: no key that does nothing.
        <View key={key} style={[styles.key, { height: roomy ? 58 : 48 }]} />
      ) : (
        <Press
          key={key}
          label={key === 'delete' ? 'Delete' : key === '.' ? 'Point' : key}
          role="keyboardkey"
          disabled={disabled}
          onPress={() => say(typed(now.current, key, decimals))}
          onLongPress={key === 'delete' ? () => say('') : undefined}
          sink={0.92}
          testID={`key-${key}`}
          style={[styles.key, { height: roomy ? 58 : 48 }]}
        >
          {key === 'delete' ? (
            <Icon name="erase" size={26} />
          ) : (
            <Words as="strip" color={ground.text} style={[styles.digit, small && styles.less]}>
              {key}
            </Words>
          )}
        </Press>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  keys: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 },
  key: { width: '33.33%', alignItems: 'center', justifyContent: 'center', borderRadius: 20 },
  digit: { fontFamily: FACE.anton, fontSize: 30, lineHeight: 44 },
  less: { fontSize: 27, lineHeight: 40 },
});
