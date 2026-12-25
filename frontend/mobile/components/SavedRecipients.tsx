import { StyleSheet, View } from 'react-native';

import { useHiddenAmounts } from '../hooks/useHiddenAmounts';
import { IconButton, Icon, Press, Switch, useGround, Words } from './kit';

type Choice = { key: string; label: string; detail: string };

/** Phones or bank accounts that were kept for next time: tap one to use it, the cross forgets it. Not seen while amounts are hidden. */
export function SavedRecipients({ choices, onPick, onRemove }: { choices: Choice[]; onPick: (key: string) => void; onRemove: (key: string) => void }) {
  const { hidden, isHydrated } = useHiddenAmounts();
  const { line } = useGround();
  if (!isHydrated || hidden || choices.length === 0) return null;
  return (
    <View>
      <Words as="detail" muted>
        Used before
      </Words>
      {choices.map((choice, i) => (
        <View key={choice.key} style={[styles.row, i > 0 && { borderTopWidth: 1, borderTopColor: line }]}>
          <Press label={`Use saved ${choice.label} ending ${choice.detail.slice(-4)}`} onPress={() => onPick(choice.key)} style={styles.pick}>
            <Words as="name" lines={1} style={styles.name}>
              {choice.label}
            </Words>
            <Words as="label" muted num>{`··${choice.detail.slice(-4)}`}</Words>
            <Icon name="go" size={18} />
          </Press>
          <IconButton icon="close" size={18} label={`Delete saved ${choice.label} ending ${choice.detail.slice(-4)}`} onPress={() => onRemove(choice.key)} />
        </View>
      ))}
    </View>
  );
}

export function SaveRecipientSwitch({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  return (
    <View style={styles.row}>
      <Words as="label" style={styles.grow}>
        Save for next time
      </Words>
      <Switch label="Save for next time" value={value} onChange={onChange} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 52 },
  pick: { flex: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 },
  grow: { flex: 1 },
  name: { flexShrink: 1 },
});
