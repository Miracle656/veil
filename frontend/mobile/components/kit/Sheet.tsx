import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, StyleSheet, View, type Text } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { getCover, subscribeToCover } from '../../lib/cover';
import { DIM } from '../../theme/grounds';
import { BLOCK_SIDE, CORNER, TIME, UNDER_BUTTON } from '../../theme/measures';
import { On, useRolesOf, type GroundName } from './ground';
import { clamp, go } from './motion';
import { useMeasures } from './useMeasures';
import { Words } from './Words';

/**
 * A question or an answer that comes up from below: 320, over black at 60%. Back, a
 * tap outside and a pull on its top close it. TalkBack starts at its title and
 * cannot leave it. It stays above the keyboard: it moves with it, and only when the
 * keyboard stands still is a long sheet made shorter by as much. Its height is never
 * animated: only React lays the sheet out, and the animation only moves it.
 */
export function Sheet({
  visible,
  onClose,
  title,
  shout,
  on = 'paper',
  held,
  children,
  testID,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  /** The title in Anton: "Use real money?". */
  shout?: boolean;
  on?: GroundName;
  /** Something is being sent: it cannot be closed until that has ended. */
  held?: boolean;
  children?: ReactNode;
  testID?: string;
}) {
  const ground = useRolesOf(on);
  const calm = useReduceMotion();
  const { height, bottom, threeButtons } = useMeasures();
  const [there, setThere] = useState(visible);
  const words = useRef<Text>(null);
  /** 0 below the screen, 1 in its place. */
  const k = useSharedValue(0);
  const tall = useSharedValue(height);
  const finger = useSharedValue(0);
  const keys = useReanimatedKeyboardAnimation();
  // A sheet is a window of its own and would lie over the cover of a left app.
  const covered = useSyncExternalStore(subscribeToCover, getCover, getCover).is !== 'off';

  if (visible && !there) setThere(true);
  useEffect(() => {
    if (!there) return;
    if (visible) {
      finger.value = 0;
      k.value = go(1, TIME.sheet, calm);
    } else {
      k.value = go(0, TIME.back, calm, undefined, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(setThere, false);
      });
    }
  }, [visible, there, calm, k, finger]);

  /** How far the keyboard reaches above what Android keeps for itself, once it stands still. */
  const [lifted, setLifted] = useState(0);
  useAnimatedReaction(
    () => (keys.progress.value >= 1 ? Math.max(0, -keys.height.value - bottom) : keys.progress.value <= 0 ? 0 : -1),
    (now, before) => {
      if (now >= 0 && now !== before) scheduleOnRN(setLifted, now);
    },
    [bottom],
  );
  const panel = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - k.value) * tall.value + finger.value - Math.max(0, -keys.height.value - bottom) }] }));
  const dim = useAnimatedStyle(() => ({ opacity: k.value * (1 - clamp(finger.value / Math.max(1, tall.value))) }));

  if (!there) return null;
  const close = () => {
    if (!held) onClose();
  };
  const pull = Gesture.Pan()
    .enabled(!held)
    .activeOffsetY(8)
    .onUpdate((e) => {
      finger.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (finger.value > 90 || e.velocityY > 700) scheduleOnRN(close);
      else finger.value = go(0, TIME.pill, calm);
    });
  return (
    <Modal visible={!covered} transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <GestureHandlerRootView style={styles.all}>
        <Animated.View style={[styles.dim, dim]}>
          <Pressable style={styles.all} onPress={close} accessibilityRole="button" accessibilityLabel="Close" testID="sheet-outside" />
        </Animated.View>
        <On on={on}>
          <Animated.View
            onLayout={(e) => {
              tall.value = e.nativeEvent.layout.height;
            }}
            testID={testID}
            style={[styles.panel, { backgroundColor: ground.bg, maxHeight: height * 0.9 - lifted }, panel]}
          >
            <GestureDetector gesture={pull}>
              <View style={styles.grip} collapsable={false}>
                <View style={[styles.bar, { backgroundColor: ground.outline }]} />
              </View>
            </GestureDetector>
            <ScrollView
              bounces={false}
              overScrollMode="never"
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              onLayout={() => words.current && AccessibilityInfo.sendAccessibilityEvent?.(words.current, 'focus')}
              contentContainerStyle={{ paddingHorizontal: BLOCK_SIDE, paddingBottom: (threeButtons ? 0 : bottom) + UNDER_BUTTON }}
            >
              <Words ref={words} as={shout ? 'shout' : 'heading'} style={shout && styles.shout}>
                {title}
              </Words>
              {children}
            </ScrollView>
            {/* Under the line a long sheet may scroll, under three buttons it may not. */}
            {threeButtons ? <View style={{ height: bottom }} testID="sheet-floor" /> : null}
          </Animated.View>
        </On>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  all: { flex: 1 },
  dim: { ...StyleSheet.absoluteFillObject, backgroundColor: DIM },
  panel: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: CORNER.block, borderTopRightRadius: CORNER.block, overflow: 'hidden' },
  grip: { height: 40, alignItems: 'center', paddingTop: 14 },
  bar: { width: 36, height: 4, borderRadius: 2 },
  shout: { fontSize: 50, lineHeight: 55 },
});
