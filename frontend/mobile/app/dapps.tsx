/**
 * Apps on Stellar: the ones Veil opens, read from the list the browser itself goes by
 * (lib/dappAllowlist.ts), so that what is shown and what opens cannot differ.
 */
import { useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Field, Head, Icon, Row, Screen, TextLink, useGround, Words } from '../components/kit';
import { Text } from '../components/settings/parts';
import { filterDapps, type DappEntry } from '../lib/dappAllowlist';

export default function AppsScreen() {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const found = useMemo(() => filterDapps(query), [query]);
  return (
    <Screen testID="dapp-directory" keyboard head={<Head title="Apps" />}>
      <View style={styles.page}>
        <Text>They open inside Veil. When one asks for your address or your signature, Veil shows you what it asks for and waits for your answer. Not every app offers Veil.</Text>
        <Field
          label="Look for an app"
          placeholder="Name or kind, like Swap"
          before={<Icon name="search" size={20} weight={2} />}
          value={query}
          onChange={setQuery}
          input={{ returnKeyType: 'search' }}
          style={styles.search}
          testID="dapp-search"
        />
        {found.length === 0 ? (
          <View testID="dapp-directory-empty">
            <Words muted live>{`Nothing on the list is called “${query.trim()}”.`}</Words>
            <TextLink label="Show all of them" onPress={() => setQuery('')} />
          </View>
        ) : (
          found.map((entry, i) => (
            <Row
              key={entry.id}
              first={i === 0}
              left={<Picture entry={entry} />}
              name={entry.name}
              detail={entry.description}
              label={`${entry.name}. ${entry.description} It opens ${entry.origin.replace('https://', '')}`}
              onPress={() => router.push({ pathname: '/dapp', params: { origin: entry.origin } })}
              testID={`dapp-row-${entry.id}`}
            />
          ))
        )}
      </View>
    </Screen>
  );
}

/** Its own picture, or its first letter when that does not come. */
function Picture({ entry }: { entry: DappEntry }) {
  const ground = useGround();
  const [failed, setFailed] = useState(false);
  return (
    <View style={[styles.picture, { backgroundColor: ground.field }]} importantForAccessibility="no-hide-descendants">
      {failed ? <Words as="name">{entry.name.slice(0, 1).toUpperCase()}</Words> : <Image source={{ uri: entry.icon }} style={styles.image} onError={() => setFailed(true)} accessibilityIgnoresInvertColors />}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16 },
  search: { marginTop: 8, marginBottom: 10 },
  picture: { width: 40, height: 40, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  image: { width: 40, height: 40 },
});
