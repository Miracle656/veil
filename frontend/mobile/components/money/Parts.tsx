import { StyleSheet, View } from 'react-native';

import { formatUnits } from '../../services/send';
import { Press, Words, useGround } from '../kit';

const PARTS = [25, 50, 75, 100] as const;

/** A share of what can be sent, never more: two decimals from 1 up, unless it is all of it. */
export function shareOf(most: bigint, part: number): string {
  if (part === 100) return formatUnits(most);
  const share = (most * BigInt(part)) / 100n;
  return formatUnits(share >= 10_000_000n ? share - (share % 100_000n) : share);
}

/** 25%, 50%, 75%, Max. Grey while there is nothing to take a part of. */
export function Parts({ most, onPick }: { most: bigint | null; onPick: (typed: string) => void }) {
  const ground = useGround();
  return (
    <View style={styles.parts}>
      {PARTS.map((part) => (
        <Press
          key={part}
          onPress={() => most && onPick(shareOf(most, part))}
          disabled={!most}
          haptic
          label={part === 100 ? 'All of it' : `${part}%`}
          style={[styles.part, { borderColor: most ? ground.outline : ground.line }]}
          testID={`part-${part}`}
        >
          <Words as="pill" color={most ? ground.text : ground.muted}>
            {part === 100 ? 'Max' : `${part}%`}
          </Words>
        </Press>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  parts: { flexDirection: 'row', gap: 8 },
  part: { flex: 1, minHeight: 48, borderRadius: 48, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
