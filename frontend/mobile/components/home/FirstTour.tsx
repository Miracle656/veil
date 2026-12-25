import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { endFirstTour, isFirstTour, subscribeToTour } from '../../lib/firstTour';
import { CORNER } from '../../theme/measures';
import { Button, IconButton, On, useRolesOf, Words } from '../kit';

/**
 * The first tour, in one card on Home: how money comes in. It is there for somebody new
 * until they close it, or have been to Receive by any way.
 */
export function FirstTour() {
  const router = useRouter();
  const { bg } = useRolesOf('teal');
  const [there, setThere] = useState(false);
  useEffect(() => {
    let here = true;
    void isFirstTour().then((first) => here && setThere(first));
    const stop = subscribeToTour(() => setThere(false));
    return () => {
      here = false;
      stop();
    };
  }, []);
  if (!there) return null;
  return (
    <On on="teal">
      <View style={[styles.card, { backgroundColor: bg }]} testID="first-tour">
        <View style={styles.top}>
          <Words as="title" style={styles.title}>
            Get paid
          </Words>
          <IconButton icon="close" label="Close" onPress={() => void endFirstTour()} style={styles.close} testID="first-tour-close" />
        </View>
        <Words>Money comes in by your address. Show its code to who pays you, or send them the address.</Words>
        <Button label="Show my address" onPress={() => router.push('/receive')} style={styles.button} testID="first-tour-receive" />
      </View>
    </On>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: CORNER.note, padding: 18, paddingTop: 10, marginTop: 4, marginBottom: 6 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { flexShrink: 1 },
  close: { marginRight: -12 },
  button: { marginTop: 16 },
});
