import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, BackHandler, StyleSheet, View, type Text } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { usePathname } from 'expo-router';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withDelay, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useWhatsNew } from '../../hooks/useWhatsNew';
import { useReduceMotion } from '../../hooks/useReduceMotion';
import { HOME_PATH, type WhatsNewCard, type WhatsNewState } from '../../lib/whatsNew';
import { SIDE, UNDER_BUTTON } from '../../theme/measures';
import { Button, fitAnton, go, IconButton, Mark, On, Pair, useGround, useMeasures, Words, LAYER, useHoldClock, useLowest } from '../kit';
import { Picture } from './pictures';

/** A card stays this long. */
export const CARD_MS = 6500;
/** After Home is there, before the cards come up by themselves. */
const FIRST_LOOK_MS = 700;
const COME_MS = 260;

/** What a finger that has left the card meant. */
export function meant({ x, dy, ms, width }: { x: number; dy: number; ms: number; width: number }): 'close' | 'back' | 'next' | 'stay' {
  'worklet';
  if (dy > 110) return 'close';
  if (ms < 240 && dy < 8) return x < width * 0.34 ? 'back' : 'next';
  return 'stay';
}

/**
 * What's new, over Home, like a status: five cards, one after the other. A tap goes
 * on, a tap at the left goes back, a finger that rests stops it, a pull down puts it
 * away. With reduced motion or TalkBack nothing moves by itself and there are buttons.
 * Which cards, and whether they may come at all, is in lib/whatsNew.ts.
 */
export function WhatsNew() {
  const { open, close, tryIt } = useWhatsNew();
  const pathname = usePathname();
  // Asked for in Settings it comes at once. By itself it lets somebody arrive first.
  const [late, setLate] = useState<WhatsNewState['open']>(null);
  const atOnce = pathname !== HOME_PATH;
  useEffect(() => {
    if (!open || atOnce) return;
    const wait = setTimeout(() => setLate(open), FIRST_LOOK_MS);
    return () => clearTimeout(wait);
  }, [open, atOnce]);
  const shown = open && (atOnce || late === open) ? open : null;
  return shown ? <Story {...shown} onClose={close} onTry={tryIt} /> : null;
}

type StoryProps = { cards: WhatsNewCard[]; animate: boolean; movesOnByItself: boolean; onClose: () => void; onTry: (card: WhatsNewCard) => void };

export function Story({ cards, animate, movesOnByItself, onClose, onTry }: StoryProps) {
  const { width, height, bottom } = useMeasures();
  const calm = useReduceMotion() || !animate;
  const auto = movesOnByItself && !calm;
  const [i, setI] = useState(0);
  const at = useRef(0);
  const card = cards[Math.min(i, cards.length - 1)];
  useLowest(card.on, LAYER.news);
  useHoldClock();

  /** 0 in its place, 1 below the screen. */
  const down = useSharedValue(1);
  const finger = useSharedValue(0);
  /** How much of this card's time is over. */
  const time = useSharedValue(0);
  const resting = useSharedValue(0);
  const began = useSharedValue(0);
  const leaving = useRef(false);

  const run = useCallback(
    (over: () => void) => {
      const left = (1 - time.value) * CARD_MS;
      time.value = withTiming(1, { duration: left, easing: Easing.linear, reduceMotion: ReduceMotion.Never }, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(over);
      });
    },
    [time],
  );

  const leave = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    cancelAnimation(time);
    if (calm) {
      onClose();
      return;
    }
    down.value = go(1, COME_MS, calm, undefined, () => {
      'worklet';
      scheduleOnRN(onClose);
    });
  }, [calm, down, onClose, time]);

  const show = useCallback(
    (next: number) => {
      if (next >= cards.length) {
        leave();
        return;
      }
      at.current = Math.max(0, next);
      cancelAnimation(time);
      time.value = 0;
      setI(at.current);
    },
    [cards.length, leave, time],
  );
  const next = useCallback(() => show(at.current + 1), [show]);
  const back = useCallback(() => show(at.current - 1), [show]);

  useEffect(() => {
    down.value = go(0, COME_MS, calm);
  }, [down, calm]);
  // A card's time begins when it is there. The first one also has to come up.
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!auto) return;
    run(next);
    return () => cancelAnimation(time);
  }, [auto, i, turn, run, next, time]);

  useEffect(() => {
    const heard = BackHandler.addEventListener('hardwareBackPress', () => {
      leave();
      return true;
    });
    return () => heard.remove();
  }, [leave]);

  const settle = useCallback(
    (what: ReturnType<typeof meant>) => {
      if (what === 'close') leave();
      else if (what === 'next') next();
      else if (what === 'back' && at.current > 0) back();
      // Back on the first card begins it again; a finger that rested lets it go on.
      else {
        if (what === 'back') time.value = 0;
        setTurn((n) => n + 1);
      }
    },
    [leave, next, back, time],
  );
  const touch = Gesture.Pan()
    .minDistance(0)
    .withTestId('news-touch')
    .onBegin(() => {
      began.value = Date.now();
      cancelAnimation(time);
      resting.value = withDelay(240, withTiming(1, { duration: 160, reduceMotion: ReduceMotion.Never }), ReduceMotion.Never);
    })
    .onUpdate((e) => {
      finger.value = Math.max(0, e.translationY);
    })
    .onFinalize((e) => {
      cancelAnimation(resting);
      resting.value = 0;
      const what = meant({ x: e.absoluteX, dy: finger.value, ms: Date.now() - began.value, width });
      if (what !== 'close') finger.value = go(0, COME_MS, calm);
      scheduleOnRN(settle, what);
    });

  const whole = useAnimatedStyle(() => {
    const dy = finger.value > 6 ? finger.value : 0;
    return {
      borderRadius: dy ? 32 : 0,
      transform: [{ translateY: down.value * height + dy }, { scale: 1 - dy / 4600 }],
    };
  });
  const last = i === cards.length - 1;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.above, whole]} accessibilityViewIsModal testID="whats-new">
      <On on={card.on}>
        <Face card={card} count={cards.length} at={i} time={time} resting={resting} auto={auto} onClose={leave} touch={touch}>
          <View style={[styles.go, { bottom: bottom + UNDER_BUTTON }]}>
            {auto ? (
              <Button label="Try it" onPress={() => onTry(card)} testID="news-try" />
            ) : (
              <Pair>
                <Button outline label="Try it" onPress={() => onTry(card)} testID="news-try" />
                <Button label={last ? 'Close' : 'Next'} onPress={next} testID="news-next" />
              </Pair>
            )}
          </View>
        </Face>
      </On>
    </Animated.View>
  );
}

function Face({ card, count, at, time, resting, auto, onClose, touch, children }: { card: WhatsNewCard; count: number; at: number; time: SharedValue<number>; resting: SharedValue<number>; auto: boolean; onClose: () => void; touch: ReturnType<typeof Gesture.Pan>; children: React.ReactNode }) {
  const ground = useGround();
  const { width, top, bottom, small, narrow } = useMeasures();
  const title = useRef<Text>(null);
  useEffect(() => {
    if (!auto && title.current) AccessibilityInfo.sendAccessibilityEvent?.(title.current, 'focus');
  }, [auto, card.id]);
  const paused = useAnimatedStyle(() => ({ opacity: resting.value }));
  const [size, high] = small ? [50, 52] : [60, 61];
  const lines = card.title.split('\n');
  const fits = Math.min(...lines.map((line) => fitAnton(line.toUpperCase(), narrow ? 49 : size, width - 2 * SIDE)));
  return (
    <View style={[styles.face, { backgroundColor: ground.bg, paddingTop: top, paddingBottom: bottom + 88 }]}>
      <StatusBar style={ground.dark ? 'light' : 'dark'} />
      <View style={[styles.bars, { top: top + 6 }]} importantForAccessibility="no-hide-descendants">
        {Array.from({ length: count }, (_, j) => (
          <Bar key={j} time={time} is={j < at ? 'over' : j > at ? 'to come' : auto ? 'now' : 'over'} dark={ground.dark} />
        ))}
      </View>
      <View style={styles.head}>
        <Mark size={26} />
        <Words as="label">What’s new</Words>
        <Animated.View style={paused} importantForAccessibility="no-hide-descendants">
          <Words as="label" muted>
            Stopped
          </Words>
        </Animated.View>
        <IconButton icon="close" label="Close" onPress={onClose} style={styles.close} testID="news-close" />
      </View>
      <Words ref={title} as="shout" label={card.title.replace('\n', ' ')} style={{ fontSize: fits, lineHeight: Math.max(high, Math.ceil(fits * 1.02)), paddingHorizontal: SIDE, marginTop: small ? 0 : 6 }}>
        {card.title}
      </Words>
      <Words style={[styles.sentence, { paddingTop: small ? 8 : 12 }]}>{card.sentence}</Words>
      <Picture key={card.id} card={card} plays={auto} />
      {auto ? (
        // Above the words and the picture, under the way out and the button.
        <GestureDetector gesture={touch}>
          <View collapsable={false} style={[styles.touch, { top: top + 66, bottom: bottom + 84 }]} importantForAccessibility="no" testID="news-touch" />
        </GestureDetector>
      ) : null}
      {children}
    </View>
  );
}

function Bar({ time, is, dark }: { time: SharedValue<number>; is: 'over' | 'now' | 'to come'; dark: boolean }) {
  const ground = useGround();
  const fill = useAnimatedStyle(() => ({ transform: [{ translateX: `${(is === 'over' ? 0 : is === 'to come' ? -1 : time.value - 1) * 100}%` as const }] }));
  return (
    <View style={[styles.bar, { backgroundColor: dark ? 'rgba(246,247,248,0.28)' : 'rgba(15,15,15,0.22)' }]}>
      <Animated.View style={[styles.fill, { backgroundColor: ground.button }, fill]} />
    </View>
  );
}

const styles = StyleSheet.create({
  // Above the app, below the cover and the opening.
  above: { zIndex: 500, elevation: 500, overflow: 'hidden' },
  face: { flex: 1 },
  bars: { position: 'absolute', left: SIDE, right: SIDE, flexDirection: 'row', gap: 5 },
  bar: { flex: 1, height: 4, borderRadius: 4, overflow: 'hidden' },
  fill: { flex: 1, borderRadius: 4 },
  head: { height: 66, paddingTop: 14, paddingLeft: SIDE, paddingRight: 6, flexDirection: 'row', alignItems: 'center', gap: 8 },
  close: { marginLeft: 'auto' },
  sentence: { paddingHorizontal: SIDE },
  touch: { position: 'absolute', left: 0, right: 0 },
  go: { position: 'absolute', left: SIDE, right: SIDE },
});
