import { Image, StyleSheet } from 'react-native';

import { SPLASH_IMAGE_WIDTH } from '../lib/brandSplash';

/**
 * The mark as the native splash draws it: the very same file at the very same
 * size. Centre it on the window and it lies exactly on top of the native one.
 */
export function SplashMark() {
  return (
    <Image
      testID="splash-mark"
      source={require('../assets/images/splash-icon.png')}
      style={styles.mark}
      resizeMode="contain"
      // Android fades a picture in by default, which would blink at the hand-over.
      fadeDuration={0}
    />
  );
}

const styles = StyleSheet.create({
  mark: { width: SPLASH_IMAGE_WIDTH, height: SPLASH_IMAGE_WIDTH },
});
