import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Appearance, Easing, Image, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  BRAND_NAME,
  MAKER_NAME,
  MAKER_PREFIX,
  SPLASH_FAILSAFE_MS,
  SPLASH_IMAGE_WIDTH,
  SPLASH_TIMING,
  splashPalette,
} from '../lib/brandSplash';
import { isFestiveSeason, snowColour, snowflakes } from '../lib/festive';
import { fontFamily } from '../theme/typography';

// The very files the native splash draws, so the mark is identical to the pixel.
// The same mark wearing snow, drawn in the same place at the same size, so
// in December it takes over from the plain one the native splash showed
// without anything moving. See lib/festive.ts for the dates.
const FESTIVE_MARK = {
  light: require('../assets/images/splash-icon-light-festive.png'),
  dark: require('../assets/images/splash-icon-dark-festive.png'),
};

const MARK = {
  light: require('../assets/images/splash-icon-light.png'),
  dark: require('../assets/images/splash-icon-dark.png'),
} as const;

/**
 * The opening screen. See lib/brandSplash.ts for what it is and why it is
 * built this way. Mount it once, above the rest of the app; it removes itself.
 */
export function BrandSplash({ onDone }: { onDone?: () => void }) {
  const insets = useSafeAreaInsets();
  // Read once: the native splash did not change with the phone's setting
  // half-way through either.
  const palette = useRef(splashPalette(Appearance.getColorScheme())).current;
  const text = useRef(new Animated.Value(0)).current;
  const screen = useRef(new Animated.Value(1)).current;
  const [gone, setGone] = useState(false);
  const finished = useRef(false);

  // December only: a little snow behind the mark. Decided once, on mount.
  const festive = useRef(isFestiveSeason()).current;
  const flakes = useRef(festive ? snowflakes() : []).current;
  const snow = useRef(new Animated.Value(0)).current;
  // Off until the phone has said motion is fine, so nothing moves for someone
  // who asked for reduced motion.
  const [snowing, setSnowing] = useState(false);
  const { width, height } = useWindowDimensions();

  useEffect(() => {
    let cancelled = false;
    const finish = () => {
      if (finished.current) return;
      finished.current = true;
      setGone(true);
      onDone?.();
    };

    // Whatever the animation does, the screen comes down.
    const failsafe = setTimeout(finish, SPLASH_FAILSAFE_MS);

    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let animation: Animated.CompositeAnimation | undefined;

    const run = (reduceMotion: boolean) => {
      if (cancelled) return;
      if (reduceMotion) {
        // No fades: show everything at once, hold, then cut to the app.
        text.setValue(1);
        holdTimer = setTimeout(finish, SPLASH_TIMING.textIn + SPLASH_TIMING.hold);
        return;
      }
      if (festive) {
        setSnowing(true);
        // Its own clock, running for as long as the screen is up. It is not
        // part of the sequence below, so it can never hold the screen open.
        Animated.timing(snow, {
          toValue: 1,
          duration: SPLASH_FAILSAFE_MS,
          easing: Easing.linear,
          useNativeDriver: true,
        }).start();
      }
      animation = Animated.sequence([
        Animated.timing(text, { toValue: 1, duration: SPLASH_TIMING.textIn, useNativeDriver: true }),
        Animated.delay(SPLASH_TIMING.hold),
        Animated.timing(screen, { toValue: 0, duration: SPLASH_TIMING.out, useNativeDriver: true }),
      ]);
      animation.start(finish);
    };

    AccessibilityInfo.isReduceMotionEnabled()
      .then(run)
      .catch(() => run(false));

    return () => {
      // Unmounted from outside: nothing may fire afterwards, onDone included.
      cancelled = true;
      finished.current = true;
      clearTimeout(failsafe);
      if (holdTimer) clearTimeout(holdTimer);
      animation?.stop();
      snow.stopAnimation();
    };
    // Runs once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (gone) return null;

  return (
    <Animated.View
      testID="brand-splash"
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${BRAND_NAME}, ${MAKER_PREFIX} ${MAKER_NAME}`}
      style={[StyleSheet.absoluteFill, styles.screen, { backgroundColor: palette.background, opacity: screen }]}
    >
      {snowing ? (
        <View testID="brand-splash-snow" style={StyleSheet.absoluteFill} pointerEvents="none">
          {flakes.map((f, i) => (
            <Animated.View
              key={i}
              style={{
                position: 'absolute',
                left: f.x * width,
                top: f.y * height,
                width: f.size,
                height: f.size,
                borderRadius: f.size / 2,
                backgroundColor: snowColour(palette.scheme),
                opacity: f.opacity,
                transform: [
                  { translateY: snow.interpolate({ inputRange: [0, 1], outputRange: [0, f.fall * height] }) },
                  { translateX: snow.interpolate({ inputRange: [0, 1], outputRange: [0, f.drift] }) },
                ],
              }}
            />
          ))}
        </View>
      ) : null}

      {/* Centred on the full window, exactly where the native splash put it. */}
      <View style={styles.centre} pointerEvents="none">
        <Image
          testID={festive ? 'brand-splash-mark-festive' : 'brand-splash-mark'}
          source={(festive ? FESTIVE_MARK : MARK)[palette.scheme]}
          style={styles.mark}
          resizeMode="contain"
        />
        {/* Hung below the centre rather than stacked with the mark, so adding
            the name does not push the mark up. */}
        <Animated.Text
          style={[styles.name, { color: palette.name, opacity: text }]}
          allowFontScaling={false}
        >
          {BRAND_NAME}
        </Animated.Text>
      </View>

      <Animated.View
        pointerEvents="none"
        style={[styles.maker, { bottom: Math.max(insets.bottom, 16) + 28, opacity: text }]}
      >
        <Text style={[styles.makerPrefix, { color: palette.makerPrefix }]} allowFontScaling={false}>
          {MAKER_PREFIX}
        </Text>
        <Text style={[styles.makerName, { color: palette.makerName }]} allowFontScaling={false}>
          {MAKER_NAME}
        </Text>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  screen: {
    // Above every screen, sheet and banner in the app.
    zIndex: 9999,
    elevation: 9999,
  },
  centre: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mark: {
    width: SPLASH_IMAGE_WIDTH,
    height: SPLASH_IMAGE_WIDTH,
  },
  name: {
    position: 'absolute',
    // Half the image, less the empty margin the image carries below the mark.
    top: '50%',
    marginTop: SPLASH_IMAGE_WIDTH / 2 - 44,
    fontFamily: fontFamily.heading,
    fontSize: 40,
    lineHeight: 48,
    letterSpacing: 0.5,
  },
  maker: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  makerPrefix: {
    fontFamily: fontFamily.body,
    fontSize: 14,
    lineHeight: 18,
    marginBottom: 4,
  },
  makerName: {
    fontFamily: fontFamily.bodySemiBold,
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: 0.2,
  },
});
