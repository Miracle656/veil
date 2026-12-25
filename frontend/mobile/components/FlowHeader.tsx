import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { fitAnton, IconButton, useMeasures, Words } from './kit';

/**
 * The head of a page that is not built on `Screen` yet: back and the title, as on every
 * other page. It stands in the padding of its page, so back reaches out to the left.
 *
 * With nothing to go back to it goes Home. Such a page can be the first one: unlocking
 * returns straight to the screen that was covered, and a tapped notification can open
 * one from nothing.
 */
export function FlowHeader({ title, onBack }: { title: string; onBack?: () => void }) {
  const router = useRouter();
  const { width, narrow } = useMeasures();
  const back = onBack ?? (() => (router.canGoBack() ? router.back() : router.replace('/dashboard')));
  return (
    <View style={styles.row}>
      <IconButton icon="back" label="Back" onPress={back} style={styles.back} />
      <Words as="title" lines={1} style={{ fontSize: fitAnton(title.toUpperCase(), narrow ? 34 : 38, width - 96), flexShrink: 1 }}>
        {title}
      </Words>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 60 },
  back: { marginLeft: -12 },
});
