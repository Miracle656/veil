import { StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';

import { SPLASH_BACKGROUND } from '../lib/brandSplash';
import { SplashMark } from './SplashMark';

/**
 * What stands on the screen while the app is still finding out where to go. It
 * is the picture of the opening screen (components/BrandSplash.tsx), so every
 * short wait at the start looks like that one picture held a little longer, and
 * never like an empty page in between.
 */
export function OpeningGround() {
  return (
    <View
      testID="opening-ground"
      style={styles.ground}
      accessible
      accessibilityLabel="Opening Veil"
    >
      {/* Dark ground in both themes, so the clock above it stays light. */}
      <StatusBar style="light" />
      <SplashMark />
    </View>
  );
}

const styles = StyleSheet.create({
  ground: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: SPLASH_BACKGROUND,
  },
});
