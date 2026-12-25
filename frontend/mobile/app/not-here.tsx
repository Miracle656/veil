import { StyleSheet } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { Block, Button, Head, Screen, useMeasures, Words } from '../components/kit';
import { notInAppWords } from '../lib/notInApp';

/**
 * Where a link lands when what it names is not in this app. It says so and
 * leads Home; see lib/notInApp.ts for the pages.
 */
export default function NotHereScreen() {
  const router = useRouter();
  const { small } = useMeasures();
  const { page } = useLocalSearchParams<{ page?: string }>();
  const { title, body } = notInAppWords(typeof page === 'string' ? page : undefined);
  // "/" sorts people: Home with a wallet, the welcome screen without one.
  const home = () => router.replace('/');
  return (
    <Screen testID="not-here-screen" head={<Head title="Not here" right={null} onBack={home} />} footOn="sand" foot={<Button label="Go to Home" onPress={home} testID="not-here-home" />}>
      <Block on="sand" style={styles.block}>
        <Words as="shout" style={small ? styles.small : styles.shout}>
          {title}
        </Words>
        <Words>{body}</Words>
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({
  block: { gap: 14 },
  shout: { fontSize: 56, lineHeight: 60 },
  small: { fontSize: 44, lineHeight: 48 },
});
