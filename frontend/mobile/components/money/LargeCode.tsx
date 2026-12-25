import { StyleSheet } from 'react-native';

import { BLOCK_SIDE, Button, Code, Sheet, useMeasures } from '../kit';

/** The code as large as the phone is wide, to be scanned from an arm away. */
export function LargeCode({ visible, onClose, title, code }: { visible: boolean; onClose: () => void; title: string; code: string }) {
  const { width, height } = useMeasures();
  return (
    <Sheet visible={visible} onClose={onClose} title={title} on="sand" testID="large-code">
      <Code size={Math.min(width - 2 * BLOCK_SIDE, height * 0.55)} style={styles.code}>
        {code || ' '}
      </Code>
      <Button label="Close" onPress={onClose} />
    </Sheet>
  );
}

const styles = StyleSheet.create({ code: { marginTop: 12, marginBottom: 14 } });
