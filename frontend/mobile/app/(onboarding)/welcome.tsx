import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';

import { Bars, Block, Button, easeOut, Mark, part, Silver, useGround, useMeasures, Words, LAYER, useLowest, useInFront } from '../../components/kit';
import { afterDrawing, noteDrawn, rise, RISE_MS } from '../../components/start/clocks';
import { TopRow, UNDER_TOP_ROW } from '../../components/start/TopRow';
import { ink } from '../../theme/grounds';
import { UNDER_BUTTON } from '../../theme/measures';

const SEEN_WELCOME_KEY = 'veil_seen_welcome';

/**
 * The first screen, for somebody without a wallet: the silver card says "Yours", the
 * yellow block says what Veil is, and there are two ways on. When the app opens on it,
 * the card and the block come up from below.
 */
export default function Welcome() {
  const router = useRouter();
  const page = useGround();
  const { height, top, bottom, small, narrow, large } = useMeasures();
  useEffect(() => afterDrawing(noteDrawn), []);

  const on = (to: '/create-wallet' | '/login?ask=1') => {
    void AsyncStorage.setItem(SEEN_WELCOME_KEY, '1').catch(() => undefined);
    router.push(to);
  };

  useLowest(useInFront() ? 'gold' : null, LAYER.screen);
  const card = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - easeOut(part(rise.value, 40, 620))) * (height - top - UNDER_TOP_ROW) }],
  }));
  const block = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - easeOut(part(rise.value, 280, RISE_MS))) * 420 }] }));
  const [size, line] = small ? [50, 53] : narrow ? [54, 57] : [64, 66];
  return (
    <View style={[styles.screen, { backgroundColor: page.bg }]} testID="welcome-screen">
      <Bars on="page" />
      <TopRow />
      <View style={styles.stage} importantForAccessibility="no-hide-descendants">
        <Animated.View style={[styles.place, card]}>
          <Silver round={26} style={[styles.card, { transform: [{ translateY: small ? (large ? -6 : 10) : 24 }, { rotate: '-11deg' }, { scale: small ? (large ? 0.7 : 0.86) : 1 }] }]}>
            <View style={styles.mark}>
              <Mark size={64} color={ink} />
            </View>
            <Words as="shout" style={styles.yours}>
              Yours
            </Words>
          </Silver>
        </Animated.View>
      </View>
      <Animated.View style={block}>
          <Block on="gold" grow={false} style={{ marginTop: 0, paddingBottom: bottom + UNDER_BUTTON }}>
            <Words as="shout" style={{ fontSize: size, lineHeight: line }}>
              A wallet that opens with a passkey
            </Words>
            <Words style={styles.what}>Send, save and trade on Stellar. No words to write down.</Words>
            <Button label="Make a wallet" onPress={() => on('/create-wallet')} testID="welcome-create" />
            <Button label="I already have one" outline onPress={() => on('/login?ask=1')} style={styles.second} testID="welcome-recover" />
          </Block>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, overflow: 'hidden' },
  stage: { flex: 1, minHeight: 0, overflow: 'visible', justifyContent: 'center' },
  place: { height: 208 },
  card: { position: 'absolute', left: '50%', marginLeft: -128, width: 330, height: 208 },
  mark: { position: 'absolute', right: 16, top: 12 },
  yours: { position: 'absolute', left: 22, bottom: 8, fontSize: 64, lineHeight: 74 },
  what: { marginTop: 12, marginBottom: 18 },
  second: { marginTop: 10 },
});
