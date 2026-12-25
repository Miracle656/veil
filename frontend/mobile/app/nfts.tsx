/**
 * Collectibles: what the wallet and its spending account hold, from the indexer and, for
 * Veil's own figures, from the ledger itself (lib/nftGallery.ts). Nothing is signed here.
 */
import { useCallback, useState } from 'react';
import { Image, RefreshControl, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Head, Icon, Line, Press, Reading, Screen, Shape, Sheet, TextLink, Trouble, useGround, useMeasures, Words } from '../components/kit';
import { loadGallery } from '../lib/nftGallery';
import { formatTokenId, truncateAddress, type NFTItem } from '../lib/nfts';
import { getOwnAddresses, listOwn } from '../lib/ownAddresses';
import { useRead } from '../services/useRead';

/** Null: there is no wallet on this phone. */
async function read() {
  const own = await getOwnAddresses();
  return own.wallet ? loadGallery(listOwn(own)) : null;
}

export default function CollectiblesScreen() {
  const router = useRouter();
  const page = useGround();
  const { width } = useMeasures();
  const gallery = useRead(read);
  const [shown, setShown] = useState<{ item: NFTItem | null; visible: boolean }>({ item: null, visible: false });
  const shut = useCallback(() => setShown((now) => ({ ...now, visible: false })), []);
  const wide = (width - 32 - 12) / 2;
  const items = gallery.is === 'ready' ? (gallery.value?.items ?? []) : [];
  const { item } = shown;
  return (
    <Screen testID="nfts-screen" head={<Head title="Collectibles" />} refresh={<RefreshControl refreshing={false} onRefresh={gallery.again} colors={[page.onButton]} progressBackgroundColor={page.button} tintColor={page.text} />}>
      <View style={styles.page}>
        {gallery.is === 'reading' ? (
          <Reading testID="nft-loading-state">
            <View style={styles.grid}>
              {[0, 1, 2, 3].map((i) => (
                <Shape key={i} width={wide} height={wide + 48} round={20} />
              ))}
            </View>
          </Reading>
        ) : gallery.is === 'failed' ? (
          // What the reader says of itself is for programmers.
          <Trouble again={gallery.again} testID="nft-error-state">
            Your collectibles could not be read just now.
          </Trouble>
        ) : (
          <>
            {gallery.value?.indexerError ? (
              <Trouble again={gallery.again} testID="nft-partial-notice">
                These are your Veil-ians. The others could not be read just now.
              </Trouble>
            ) : null}
            {items.length === 0 && !gallery.value?.indexerError ? (
              <View testID="nft-empty-state">
                <Words muted>{gallery.value ? 'Nothing here yet. Pictures and other single things you own on Stellar will show here.' : 'There is no wallet on this phone yet.'}</Words>
                {gallery.value ? <TextLink label="See the Veil-ians" onPress={() => router.push('/veil-ians')} /> : null}
              </View>
            ) : null}
            <View style={styles.grid} testID="nft-grid">
              {items.map((one) => (
                <Press key={one.id} onPress={() => setShown({ item: one, visible: true })} label={[one.name, one.collectionName].filter(Boolean).join('. ')} style={{ width: wide }}>
                  <Picture item={one} size={wide} />
                  <View style={styles.under}>
                    <Words as="name" lines={1}>
                      {one.name}
                    </Words>
                    <Words as="detail" muted lines={1}>
                      {one.collectionName ?? formatTokenId(one.tokenId)}
                    </Words>
                  </View>
                </Press>
              ))}
            </View>
          </>
        )}
      </View>
      <Sheet visible={shown.visible} onClose={shut} title={item?.name ?? ''} testID="nft-detail-view">
        {item ? (
          <>
            <View style={styles.large}>
              <Picture item={item} size={Math.min(320, width - 40)} />
            </View>
            {item.description ? <Words style={styles.about}>{item.description}</Words> : null}
            {item.collectionName ? <Line first name="Collection" value={item.collectionName} /> : null}
            <Line name="Number" value={String(item.tokenId)} />
            {item.attributes.map(({ trait_type, value }, i) => (
              <Line key={`${trait_type}-${i}`} name={trait_type} value={String(value)} />
            ))}
            <Line name="Its contract" value={truncateAddress(item.contractId, 6, 6)} mono />
          </>
        ) : null}
      </Sheet>
    </Screen>
  );
}

/** Its picture, or its first letter when there is none or it does not come. */
function Picture({ item, size }: { item: NFTItem; size: number }) {
  const ground = useGround();
  const [failed, setFailed] = useState(false);
  const shape = [styles.art, { width: size, height: size, backgroundColor: ground.field }];
  if (item.image && !failed) return <Image source={{ uri: item.image }} style={shape} resizeMode="cover" onError={() => setFailed(true)} accessibilityLabel={item.name} />;
  return (
    <View style={shape} testID={`nft-placeholder-${item.id}`} importantForAccessibility="no-hide-descendants">
      <Icon name="name" size={36} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8 },
  art: { borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  under: { paddingHorizontal: 4, paddingTop: 6, paddingBottom: 6 },
  large: { alignItems: 'center', marginVertical: 14 },
  about: { marginBottom: 12 },
});
