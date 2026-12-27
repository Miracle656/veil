import { useEffect, useMemo, useRef, type ReactElement, type ReactNode, type Ref } from 'react';
import { AccessibilityInfo, StyleSheet, View, type RefreshControlProps, type StyleProp, type Text, type ViewStyle } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedScrollHandler, useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { BLOCK_SIDE, CORNER, FADE, HEAD, SIDE, TIME, UNDER_BUTTON } from '../../theme/measures';
import { TYPE } from '../../theme/type';
import { IconButton } from './Button';
import { useDeckCard } from './deck/card';
import { On, useGround, useRolesOf, type GroundName } from './ground';
import { useKeyboardRoom } from './keyboard';
import { LAYER, useClockHeld, useLowest } from './lowest';
import { part, useInFront } from './motion';
import { Said } from './Note';
import { useMeasures, type Measures } from './useMeasures';
import { fitAnton, Tag, typeOf, Words } from './Words';

/** The clock and the battery, readable on `on`. Only the screen in front says so. */
export function Bars({ on }: { on: GroundName }) {
  const { dark } = useRolesOf(on);
  const front = useInFront();
  return !useClockHeld() && front ? <StatusBar style={dark ? 'light' : 'dark'} /> : null;
}

type ScreenProps = {
  /** The colour from edge to edge. */
  on?: GroundName;
  /** Usually `<Head title="Yield" />`. It never scrolls. */
  head?: ReactNode;
  /** When the head has another colour than the rest: "Perps", short. */
  headOn?: GroundName;
  children?: ReactNode;
  /** The button. It never moves, and nothing is seen behind it. */
  foot?: ReactNode;
  /** The `Keypad`. It stands on the foot and never scrolls: on any phone all twelve keys are there. */
  keys?: ReactNode;
  /** The colour of the block that ends in the foot. */
  footOn?: GroundName;
  /**
   * Height of a bar that lies over the bottom of this screen, without Android's part: TAB_BAR.
   * With `footOn`, the last block reaches under the bar and leaves that room itself.
   */
  clear?: number;
  /** The body does not scroll: the screen divides its own room, down to the edge of the phone. */
  still?: boolean;
  /** There is something to type into: the foot stays above the keyboard. */
  keyboard?: boolean;
  refresh?: ReactElement<RefreshControlProps>;
  bodyRef?: Ref<Animated.ScrollView>;
  testID?: string;
};

/**
 * A screen: one colour, a top that is one solid piece from the clock down, one body
 * that scrolls, and a foot that never moves. What scrolls goes under the head and
 * fades out over 24, only while something is scrolled away; when something is hidden
 * below, a hairline shows on the foot. As a card of a deck it moves with the card.
 */
export function Screen({ on = 'page', head, headOn = on, children, foot, keys, footOn = on, clear = 0, still, keyboard, refresh, bodyRef, testID }: ScreenProps) {
  const card = useDeckCard();
  const ground = useRolesOf(on);
  const top = useRolesOf(headOn);
  const below = useRolesOf(footOn);
  const { top: status, bottom, threeButtons } = useMeasures();
  const y = useSharedValue(0);
  const room = useSharedValue(0);
  const tall = useSharedValue(0);
  const setHead = card?.setHead;
  const front = useInFront();
  // Above a bar of its own, the bar says it (components/VeilTabBar.tsx).
  useLowest(front && !clear && (!card || card.open) ? footOn : null, card ? LAYER.card : LAYER.screen);
  useEffect(() => setHead?.(headOn), [setHead, headOn]);

  const k = card?.k;
  const coming = useAnimatedStyle(() => ({ opacity: k ? part(k.value, 0.12, 0.62) : 1 }));
  // Begun once, when it changes, and not again with every step of the finger.
  const under = useDerivedValue(() => y.value > 4);
  const beyond = useDerivedValue(() => tall.value - room.value - y.value > 4);
  const fade = useAnimatedStyle(() => ({ opacity: withTiming(under.value ? 1 : 0, { duration: TIME.calm }) }));
  const more = useAnimatedStyle(() => ({ opacity: withTiming(beyond.value ? 1 : 0, { duration: TIME.calm }) }));
  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });
  // Without a foot a screen ends at the edge: under the line it may scroll, under three buttons it may not.
  const floor = foot || clear || still || !threeButtons ? 0 : bottom;
  // A block of the foot's colour goes on into it without a seam.
  const end = foot ? (footOn === on ? 8 : 0) : clear ? (footOn === on ? clear + bottom + UNDER_BUTTON : 0) : threeButtons ? UNDER_BUTTON : bottom + UNDER_BUTTON;
  const other = headOn !== (card?.on ?? on);

  return (
    <On on={on}>
      <View testID={testID} style={[styles.screen, !card && { backgroundColor: ground.bg }]}>
        {card ? null : <Bars on={headOn} />}
        <View style={[styles.top, { paddingTop: status }]}>
          {other ? <Animated.View style={[styles.behindHead, { backgroundColor: top.bg }, coming]} /> : null}
          <On on={headOn}>{head}</On>
        </View>
        <Animated.View style={[styles.body, { marginBottom: floor }, coming]}>
          {still ? (
            <View style={styles.body}>{children}</View>
          ) : (
            <Animated.ScrollView
              ref={bodyRef}
              onScroll={onScroll}
              scrollEventThrottle={16}
              onLayout={(e) => {
                room.value = e.nativeEvent.layout.height;
              }}
              onContentSizeChange={(_w, h) => {
                tall.value = h;
              }}
              showsVerticalScrollIndicator={false}
              overScrollMode="never"
              keyboardShouldPersistTaps="handled"
              refreshControl={refresh}
              contentContainerStyle={[styles.content, { paddingBottom: end }]}
            >
              {children}
            </Animated.ScrollView>
          )}
          <Animated.View pointerEvents="none" style={[styles.fade, fade]} testID="screen-fade">
            <LinearGradient colors={[top.bg, top.clear]} style={StyleSheet.absoluteFill} />
          </Animated.View>
        </Animated.View>
        {foot ? (
          <On on={footOn}>
            <Animated.View style={[styles.foot, { paddingHorizontal: footOn === 'page' ? SIDE : BLOCK_SIDE, paddingBottom: bottom + UNDER_BUTTON }, !!keys && styles.withKeys, (!card || footOn !== card.on) && [styles.over, { backgroundColor: below.bg }], coming]}>
              <Animated.View pointerEvents="none" style={[styles.more, { backgroundColor: below.line }, more]} testID="screen-more" />
              {keys ? <View style={styles.keys}>{keys}</View> : null}
              {foot}
            </Animated.View>
          </On>
        ) : null}
        {keyboard ? <AboveKeyboard on={foot ? below.bg : ground.bg} /> : null}
        <Said over={foot ? bottom + 88 : clear + bottom + UNDER_BUTTON} />
      </View>
    </On>
  );
}

/** As high as the keyboard, without what the foot already leaves for Android. */
function AboveKeyboard({ on }: { on: string }) {
  return <View style={{ backgroundColor: on, height: useKeyboardRoom() }} testID="above-keyboard" />;
}

/** Where the title of a screen stands, and how large it can be. The deck brings its name here. */
export const TITLE_X = 52;
const TAG_ROOM = 122;
export function titleSize(title: string, measures: Pick<Measures, 'small' | 'narrow' | 'width'>, tag = true): number {
  const { fontSize = 38 } = typeOf('title', measures);
  return fitAnton(title.toUpperCase(), fontSize, measures.width - TITLE_X - SIDE - (tag ? TAG_ROOM : 0));
}

type HeadProps = {
  title: string;
  /** What stands at the right. Left out: "Test money" on the test network. Null: nothing. */
  right?: ReactNode;
  /** Between the title and the right: the little silver card of Send. */
  beside?: ReactNode;
  /** Instead of going back. */
  onBack?: () => void;
  /** A place of the bar at the bottom: a larger title, and no way back. */
  place?: boolean;
};

/** Back, the title, "Test money". 60 high. In a deck, a pull on it puts the card back. */
export function Head({ title, right, beside, onBack, place }: HeadProps) {
  const card = useDeckCard();
  const ground = useGround();
  const measures = useMeasures();
  const router = useRouter();
  const words = useRef<Text>(null);
  const opened = card?.open;
  useEffect(() => {
    // The deck behind is hidden from TalkBack, so it starts here.
    if (opened && words.current) AccessibilityInfo.sendAccessibilityEvent?.(words.current, 'focus');
  }, [opened]);
  const k = card?.k;
  const coming = useAnimatedStyle(() => ({ opacity: k ? part(k.value, 0.6, 0.95) : 1 }));
  const back = () => {
    if (onBack) onBack();
    else if (card) card.close();
    else if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  const size = titleSize(title, measures, right !== null);
  const row = (
    <View style={[styles.head, place && styles.place]} collapsable={false}>
      {place ? null : (
        <Animated.View style={coming}>
          <IconButton icon="back" label="Back" onPress={back} testID="head-back" />
        </Animated.View>
      )}
      <Words
        ref={words}
        as={place ? 'place' : 'title'}
        lines={1}
        // In a deck the name of the strip travels here and is what is seen; this one is read out.
        // Not 'transparent': Android takes that for no colour at all, and draws black.
        color={card ? ground.clear : ground.text}
        style={[styles.title, !place && { fontSize: size }]}
      >
        {title}
      </Words>
      {beside}
      <Animated.View style={[styles.right, coming]}>{right === undefined ? <Tag /> : right}</Animated.View>
    </View>
  );
  return card?.pull ? <GestureDetector gesture={card.pull}>{row}</GestureDetector> : row;
}

/** A solid block with round corners at the top that reaches the bottom of its screen. */
export function Block({ on = 'sand', children, grow = true, style, testID }: { on?: GroundName; children?: ReactNode; grow?: boolean; style?: StyleProp<ViewStyle>; testID?: string }) {
  const ground = useRolesOf(on);
  const shape = useMemo(() => [styles.block, { backgroundColor: ground.bg }, grow && styles.grow], [ground.bg, grow]);
  return (
    <On on={on}>
      <View testID={testID} style={[shape, style]}>
        {children}
      </View>
    </On>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: { zIndex: 3 },
  body: { flex: 1, minHeight: 0 },
  content: { flexGrow: 1 },
  fade: { position: 'absolute', left: 0, right: 0, top: 0, height: FADE },
  foot: { paddingTop: 12 },
  // Between two solid parts the colour behind them shines through as a hairline, so this one lies over the other.
  over: { marginTop: -1, paddingTop: 13 },
  withKeys: { paddingTop: 0 },
  keys: { marginBottom: 12 },
  behindHead: { position: 'absolute', left: 0, right: 0, top: -1, bottom: -1 },
  more: { position: 'absolute', left: 0, right: 0, top: 0, height: 1 },
  head: { height: HEAD, flexDirection: 'row', alignItems: 'center', paddingLeft: 4, paddingRight: SIDE },
  place: { paddingLeft: SIDE },
  title: { flexShrink: 1, lineHeight: TYPE.title.style.lineHeight },
  right: { marginLeft: 'auto' },
  block: { borderTopLeftRadius: CORNER.block, borderTopRightRadius: CORNER.block, paddingHorizontal: BLOCK_SIDE, paddingTop: BLOCK_SIDE, paddingBottom: 8, marginTop: 4 },
  grow: { flexGrow: 1 },
});
