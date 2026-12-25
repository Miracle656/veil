import { useEffect, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';

import { memoTrouble, type Memo, type Recipient } from '../../services/send';
import { Button, Field, Pill, Sheet, TextLink, Words } from '../kit';

const KINDS = ['Words', 'Number'] as const;

/** A memo, for an exchange that gave one with its address. */
export function MemoSheet({ visible, onClose, memo, to, needed, onKeep }: { visible: boolean; onClose: () => void; memo: Memo | null; to: Recipient | null; /** This address cannot be paid without one. */ needed?: boolean; onKeep: (memo: Memo | null) => void }) {
  const [text, setText] = useState('');
  const [type, setType] = useState('text');
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setText(memo?.text ?? '');
      setType(memo?.type ?? 'text');
    }
    wasVisible.current = visible;
  }, [visible, memo]);
  const next = text.trim() ? { text: text.trim(), type } : null;
  const wrong = memoTrouble(next, to);
  const plain = type === 'text' || type === 'id';
  return (
    <Sheet visible={visible} onClose={onClose} title={needed ? 'This address needs a memo' : 'A memo'} testID="memo-sheet">
      <Words style={styles.words}>An exchange gives you a memo with its address. Without it, it cannot tell that the money is yours. Anybody can read it.</Words>
      <Field label="Memo" placeholder="The exchange’s code, or a note" value={text} onChange={setText} trouble={wrong} input={{ keyboardType: type === 'id' ? 'number-pad' : 'default' }} testID="memo-text" />
      {plain ? <Pill options={KINDS} value={type === 'id' ? 'Number' : 'Words'} onChange={(kind) => setType(kind === 'Number' ? 'id' : 'text')} label="Kind of memo" style={styles.kind} /> : null}
      <Button label="Keep it" disabled={!next || !!wrong} onPress={() => onKeep(next)} testID="memo-keep" />
      {memo ? <TextLink label="Take the memo out" onPress={() => onKeep(null)} style={styles.out} /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  words: { marginTop: 8, marginBottom: 14 },
  kind: { marginVertical: 14, alignSelf: 'flex-start' },
  out: { alignSelf: 'center', marginTop: 4 },
});
