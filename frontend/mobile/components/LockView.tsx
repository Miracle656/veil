import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, BackHandler, Linking, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useReduceMotion } from '../hooks/useReduceMotion';
import { releaseHeldCover } from '../lib/nativeCover';
import { askPhoneLock, dropPhoneLockQuestion } from '../lib/startLock';
import { BLOCK_SIDE, CORNER, SIDE, UNDER_BUTTON } from '../theme/measures';
import { Block, Button, easeInOut, easeOut, part, useGround, useMeasures, Words, LAYER, useLowest } from './kit';
import { afterDrawing, drawnSoFar, noteDrawn, rise, RISE_MS, uncover, UNCOVER_MS, useStart } from './start/clocks';
import { HOW, SilverCover } from './start/CoverPicture';
import { silverHigh, TOP_ROW, TopRow, UNDER_TOP_ROW } from './start/TopRow';

type LockViewProps = {
  /** The phone's lock was answered. */
  onUnlocked: () => void;
  /** The phone has no lock at all, so there is nothing to ask for. */
  onNoPhoneLock: () => void;
  /**
   * `locked`: it asks for the phone's lock. `away`: the app was left and the money is
   * covered, nothing is asked yet. `open`: the cover goes up and is gone.
   */
  is?: 'locked' | 'away' | 'open';
  /** The cover has gone. */
  onGone?: () => void;
};

/** A question that brings no answer for this long may be asked again: Android can lose one. */
const LOST_AFTER_MS = 3000;
/** The cover does not wait longer than this for the screen below it. */
const BELOW_MS = 1200;

/**
 * The covered card: the start of the app with a wallet on the phone
 * (components/StartGate.tsx), the lock after a time away, and what is seen of the app
 * once it has been left. It asks for the phone's lock by itself when the card has
 * landed, and again whenever the button is pressed. When the lock is open the cover
 * slides up off the silver card and Home comes up around it.
 */
export function LockView({ onUnlocked, onNoPhoneLock, is = 'locked', onGone }: LockViewProps) {
  const measures = useMeasures();
  const { width, height, top, bottom } = measures;
  const ground = useGround();
  const calm = useReduceMotion();
  const { opening, drawn } = useStart();
  const [failed, setFailed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  // Which question is the current one. An answer to an older one is ignored.
  const question = useRef(0);
  const asking = useRef(false);
  const high = silverHigh(measures);
  useLowest(is === 'open' ? null : 'page', LAYER.cover);

  const ask = useCallback(async () => {
    const mine = ++question.current;
    setFailed(false);
    setWaiting(true);
    // The phone refuses a second question while the first is open, and a first
    // one that got lost would leave this screen with no way out.
    if (asking.current) await dropPhoneLockQuestion();
    if (mine !== question.current) return;
    asking.current = true;
    const result = await askPhoneLock();
    if (mine !== question.current) return;
    asking.current = false;
    // Unlocked, the button offers nothing more: the cover goes as soon as Home is drawn.
    setWaiting(result === 'unlocked');
    if (result === 'unlocked') onUnlocked();
    else if (result === 'no-phone-lock') onNoPhoneLock();
    else setFailed(result === 'failed');
  }, [onNoPhoneLock, onUnlocked]);

  useEffect(() => {
    if (!waiting) return;
    const lost = setTimeout(() => setWaiting(false), LOST_AFTER_MS);
    return () => clearTimeout(lost);
  }, [waiting]);

  // Ask once the card has landed, but not before the app is in front: Android
  // drops a question from an app that is not, and never answers it.
  const locked = is === 'locked';
  useEffect(() => {
    if (!locked || opening) return;
    const away = AppState.currentState === 'background' || AppState.currentState === 'inactive';
    if (!away) {
      void ask();
      return;
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      subscription.remove();
      void ask();
    });
    return () => subscription.remove();
  }, [ask, locked, opening]);

  useEffect(
    () => () => {
      question.current = -1;
    },
    [],
  );

  // Back leaves the app. It must never go to the screen underneath.
  useEffect(() => {
    if (!locked) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp();
      return true;
    });
    return () => subscription.remove();
  }, [locked]);

  // The opening may begin: what comes up from below is there.
  useEffect(() => afterDrawing(noteDrawn), []);

  // ── The cover goes up ─────────────────────────────────────────────────────
  /** Was it locked, or only covered for a moment? That one just clears. */
  const [was, setWas] = useState(is);
  if (is !== 'open' && was !== is) setWas(is);
  const away = useSharedValue(1);
  const [from, setFrom] = useState(0);
  const [late, setLate] = useState(false);
  const [seen, setSeen] = useState(is);
  if (seen !== is) {
    setSeen(is);
    setLate(false);
    setFrom(drawnSoFar());
  }
  useEffect(() => {
    if (is !== 'open') {
      uncover.value = 0;
      away.value = 1;
      return;
    }
    const patience = setTimeout(() => setLate(true), was === 'away' ? 0 : BELOW_MS);
    return () => clearTimeout(patience);
  }, [is, was, away]);
  const gone = useRef(onGone);
  useEffect(() => {
    gone.current = onGone;
  });
  const go = is === 'open' && (late || drawn > from);
  useEffect(() => {
    if (!go) return;
    // What Android held up while the app was away lies under this one, and goes first.
    releaseHeldCover();
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      uncover.value = UNCOVER_MS;
      if (was === 'locked') AccessibilityInfo.announceForAccessibility?.('Unlocked');
      gone.current?.();
    };
    if (calm) {
      end();
      return;
    }
    const over = () => {
      'worklet';
      scheduleOnRN(end);
    };
    const how = (duration: number) => ({ duration, easing: Easing.linear, reduceMotion: ReduceMotion.Never });
    if (was === 'away') {
      uncover.value = UNCOVER_MS;
      away.value = withTiming(0, how(160), over);
    } else uncover.value = withTiming(UNCOVER_MS, how(UNCOVER_MS), over);
    // Whatever the animation does, the wallet opens.
    const failsafe = setTimeout(end, UNCOVER_MS + 300);
    return () => {
      // An animation that is cut off reports its end too. It has nothing to say any more.
      ended = true;
      clearTimeout(failsafe);
    };
  }, [go, was, calm, away]);
  // An app that is opened without a lock has no cover to lift.
  useEffect(
    () => () => {
      uncover.value = UNCOVER_MS;
    },
    [],
  );

  const all = useAnimatedStyle(() => ({ opacity: away.value }));
  const around = useAnimatedStyle(() => ({ opacity: 1 - part(uncover.value, 80, UNCOVER_MS) }));
  const card = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - easeOut(part(rise.value, 40, 620))) * (height - top - UNDER_TOP_ROW) }] }));
  const cover = useAnimatedStyle(() => ({ transform: [{ translateY: -easeInOut(part(uncover.value, 0, 340)) * (high + 4) }] }));
  const foot = useAnimatedStyle(() => {
    const k = easeOut(part(rise.value, 280, RISE_MS));
    return { opacity: k, transform: [{ translateY: 36 * (1 - k) }] };
  });

  const cardTop = top + UNDER_TOP_ROW;
  const page = { backgroundColor: ground.bg };
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.above, all]} pointerEvents={is === 'open' ? 'none' : 'auto'} testID="lock-screen">
      <StatusBar style={ground.dark ? 'light' : 'dark'} />
      {/* The ground leaves the card free, so that what is under the cover is seen as it goes up. */}
      <Animated.View style={[StyleSheet.absoluteFill, around]}>
        <View style={[styles.piece, page, { top: 0, left: 0, right: 0, height: cardTop }]} />
        <View style={[styles.piece, page, { top: cardTop, left: 0, width: SIDE, height: high }]} />
        <View style={[styles.piece, page, { top: cardTop, right: 0, width: SIDE, height: high }]} />
        <View style={[styles.piece, page, { top: cardTop + high, left: 0, right: 0, bottom: 0 }]} />
        {/* A frame as thick as the corners are round: DeFi's yellow does not show beside them. */}
        <View style={[styles.corners, { borderColor: ground.bg, top: cardTop - CORNER.silver, height: high + 2 * CORNER.silver }]} />
        <View importantForAccessibility="no-hide-descendants">
          <TopRow right={<Words as="tag">Locked</Words>} />
        </View>
        <Animated.View style={[styles.foot, { paddingBottom: bottom + UNDER_BUTTON }, foot]}>
          <Words muted={!failed} align="center" live style={styles.how}>
            {failed ? 'That did not work. Please try again.' : HOW}
          </Words>
          <Button label={waiting ? 'Waiting for you' : 'Unlock'} busy={waiting} onPress={() => void ask()} testID="lock-unlock-button" />
        </Animated.View>
      </Animated.View>
      <Animated.View style={[styles.card, { top: cardTop, width: width - 2 * SIDE, height: high }, card]}>
        <Animated.View
          style={cover}
          accessible
          accessibilityLabel="Veil, locked. Your money is covered."
          importantForAccessibility={is === 'open' ? 'no-hide-descendants' : 'yes'}
        >
          <SilverCover high={high} />
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

/** Android's own page for it, or its settings when a phone does not have that page. */
const setPhoneLock = () => Linking.sendIntent('android.app.action.SET_NEW_PASSWORD').catch(() => Linking.openSettings()).catch(() => undefined);

/** Said once, to somebody whose phone opens without a lock. */
export function NoPhoneLockView({ onContinue }: { onContinue: () => void }) {
  const { bottom } = useMeasures();
  const page = useGround();
  useEffect(() => afterDrawing(noteDrawn), []);
  return (
    <View style={[styles.told, { backgroundColor: page.bg }]} testID="no-phone-lock-screen">
      <TopRow />
      <View style={{ height: UNDER_TOP_ROW - TOP_ROW }} />
      <Block on="sand" style={{ paddingBottom: bottom + UNDER_BUTTON }}>
        <Words as="shout" style={styles.shout}>
          This phone has no lock
        </Words>
        <Words style={styles.why}>
          Anyone who picks it up can open your wallet. Set a PIN or a fingerprint, and Veil will ask for it every time you open the app.
        </Words>
        <View style={styles.grow} />
        <Button label="Set a lock now" onPress={() => void setPhoneLock()} testID="no-phone-lock-set" />
        <Button label="Go on without" outline onPress={onContinue} style={styles.without} testID="no-phone-lock-continue" />
      </Block>
    </View>
  );
}


const styles = StyleSheet.create({
  above: { zIndex: 999, elevation: 999 },
  piece: { position: 'absolute' },
  foot: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: BLOCK_SIDE },
  how: { marginBottom: 18 },
  corners: { position: 'absolute', left: SIDE - CORNER.silver, right: SIDE - CORNER.silver, borderWidth: CORNER.silver, borderRadius: 2 * CORNER.silver },
  card: { position: 'absolute', left: SIDE, borderRadius: CORNER.silver, overflow: 'hidden' },
  told: { flex: 1 },
  shout: { marginTop: 6 },
  why: { marginTop: 16 },
  grow: { flex: 1, minHeight: 24 },
  without: { marginTop: 10 },
});
