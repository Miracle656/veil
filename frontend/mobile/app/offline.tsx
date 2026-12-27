import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Bars, Block, Button, useGround, useMeasures, Words } from '../components/kit';
import { TopRow, UNDER_TOP_ROW, TOP_ROW } from '../components/start/TopRow';
import { useConnectivity } from '../lib/connectivity';
import { goOnOffline } from '../lib/offlineScreen';
import { UNDER_BUTTON } from '../theme/measures';

/**
 * No connection. It must never be a dead end: "Try again" leads away as soon as the
 * check comes back online, and "Go on anyway" always leaves, for good
 * (lib/offlineScreen.ts), because a check can be wrong and the person is the better
 * judge of whether their wallet loads. What waits to be sent is said, so that nobody
 * thinks it is lost or sends it twice.
 */
export default function OfflineScreen() {
  const router = useRouter();
  const page = useGround();
  const { bottom } = useMeasures();
  const { pendingActions, refresh } = useConnectivity();
  const [looking, setLooking] = useState(false);
  const [still, setStill] = useState(false);

  const goOn = () => {
    goOnOffline();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  const tryAgain = async () => {
    setLooking(true);
    setStill(false);
    try {
      // ConnectivityGate takes this screen away when the connection is back.
      if (!(await refresh())) setStill(true);
    } finally {
      setLooking(false);
    }
  };

  const queued = pendingActions.length;
  return (
    <View style={[styles.screen, { backgroundColor: page.bg }]} testID="offline-screen">
      <Bars on="page" />
      <TopRow />
      <View style={{ height: UNDER_TOP_ROW - TOP_ROW }} />
      <Block style={{ paddingBottom: bottom + UNDER_BUTTON }}>
        <Words as="shout" style={styles.title}>
          No connection
        </Words>
        <Words style={styles.words}>
          Veil needs the internet to show your money and to send it. If you were just sending something, you will see what became of it when the connection is back.
        </Words>
        {queued > 0 ? (
          <Words style={styles.words}>
            {queued === 1 ? 'One payment waits. It goes out by itself when the connection is back.' : `${queued} payments wait. They go out by themselves when the connection is back.`}
          </Words>
        ) : null}
        <View style={styles.room} />
        {still ? (
          <Words as="detail" muted align="center" live style={styles.still}>
            Still no connection.
          </Words>
        ) : null}
        <Button label={looking ? 'Looking' : 'Try again'} busy={looking} onPress={() => void tryAgain()} testID="offline-retry-button" />
        <Button label="Go on anyway" outline onPress={goOn} style={styles.second} testID="offline-continue-button" />
      </Block>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  title: { marginTop: 6 },
  words: { marginTop: 14 },
  room: { flex: 1, minHeight: 16 },
  still: { marginBottom: 12 },
  second: { marginTop: 10 },
});
