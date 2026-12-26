import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import * as Haptics from 'expo-haptics';

import { useReduceMotion } from '../../../hooks/useReduceMotion';
import { BLOCK_SIDE, CORNER, TIME } from '../../../theme/measures';
import { On, useRolesOf, type GroundName } from '../ground';
import { LAYER, useLowest } from '../lowest';
import { Icon, type IconName } from '../Icon';
import { easeOut, go, part, useInFront } from '../motion';
import { Press } from '../Press';
import { useMeasures } from '../useMeasures';
import { fitAnton, typeOf, Words } from '../Words';
import { useOpened } from './card';
import { Edge } from './Edge';

/*
 * The people of "Who paid?": a stack of strips, one of them open. Another one is
 * opened: the strips move, the old content goes and the new one comes. Somebody pays
 * (their `on` changes): the new colour rises in their card, open or not, and then
 * what is in it changes. The stack fills the room it stands in, down to the edge.
 */

export type StackEntry = {
  id: string;
  name: string;
  /** Sand: asked. Teal: paid. */
  on: GroundName;
  /** Always in words too: "Waiting for 5 XLM", "Paid 5 XLM". */
  words: string;
  icon?: IconName;
  /** What the open card shows; it scrolls when it has to. */
  content: ReactNode;
  /** The button at its foot. */
  foot?: ReactNode;
  /** What TalkBack says when its colour has changed: "Ada paid 5 XLM." */
  news?: string;
};

/** The most of the strip that a name takes: a longer one gets smaller letters. */
const NAME = 0.46;

/** Where everything stands. `free` is the height there is, `need` what the open card needs under its strip. */
export function stackAt({ count, open, strip, free, need, inset, threeButtons }: { count: number; open: number; strip: number; free: number; need: number; inset: number; threeButtons: boolean }) {
  // More people than fit: the open card keeps its room and the stack scrolls. A stack that scrolls never runs under three buttons.
  const long = count * strip + need + inset > free;
  const under = long && threeButtons ? 0 : inset;
  const height = Math.max(long && threeButtons ? free - inset : free, count * strip + need + under);
  const ys = Array.from({ length: count }, (_, j) => (j <= open ? j * strip : height - under - (count - j) * strip));
  const end = height - under - (count - 1 - open) * strip;
  return { long, height, ys, room: end - open * strip - strip, below: long && threeButtons ? inset : 0 };
}

export function Stack({ people, open, onOpen, need, more = 0, testID = 'stack' }: { people: StackEntry[]; open: string; onOpen: (id: string) => void; /** The height the open card needs. Left out: as drawn. */ need?: number; /** What it needs beside that, for another line. */ more?: number; testID?: string }) {
  const { small, large, bottom, threeButtons } = useMeasures();
  const calm = useReduceMotion();
  const [free, setFree] = useState(0);
  const scroller = useRef<Animated.ScrollView>(null);
  const count = people.length;
  const at = Math.max(0, people.findIndex((p) => p.id === open));
  const strip = count > 4 ? (small ? 48 : 62) : small ? 58 : 72;
  const wants = (need ?? (small ? (large ? 352 : 326) : 412)) + more;
  const place = stackAt({ count, open: at, strip, free, need: wants, inset: bottom, threeButtons });
  const top = place.long ? Math.max(0, (at - 1) * strip) : 0;
  const front = useInFront();
  const opened = useOpened();
  // A stack that scrolls ends above the three buttons.
  useLowest(front && opened && free > 0 && !place.below ? (people.at(-1)?.on ?? null) : null, LAYER.people);
  const first = useRef(true);
  useEffect(() => {
    if (!free) return;
    scroller.current?.scrollTo({ y: top, animated: !first.current && !calm });
    first.current = false;
  }, [top, free, calm]);
  return (
    <View style={styles.all} onLayout={(e) => setFree(e.nativeEvent.layout.height)} testID={testID}>
      {free ? (
        <Animated.ScrollView ref={scroller} scrollEnabled={place.long} showsVerticalScrollIndicator={false} overScrollMode="never" style={{ marginBottom: place.below }} contentContainerStyle={{ height: place.height, overflow: 'hidden' }}>
          {people.map((person, j) => (
            <Person key={person.id} person={person} order={j} y={place.ys[j]} strip={strip} height={place.height} room={place.room} open={j === at} first={!j} onOpen={onOpen} />
          ))}
        </Animated.ScrollView>
      ) : null}
    </View>
  );
}

function Person({ person, order, y, strip, height, room, open, first, onOpen }: { person: StackEntry; order: number; y: number; strip: number; height: number; room: number; open: boolean; first: boolean; onOpen: (id: string) => void }) {
  const calm = useReduceMotion();
  const measures = useMeasures();
  /** What the card says now: the person as they were, until the new colour has risen. */
  const [was, setWas] = useState<StackEntry | null>(null);
  const [seen, setSeen] = useState(person);
  const { id, name } = person;
  if (seen !== person) {
    if (seen.on !== person.on && !calm) setWas(seen);
    setSeen(person);
  }
  const now = was ?? person;
  const ground = useRolesOf(now.on);
  const rising = useRolesOf(person.on);
  const paid = !!was;

  const place = useSharedValue(y);
  useEffect(() => {
    place.value = go(y, TIME.person, calm);
  }, [y, calm, place]);
  /** Milliseconds since this card was opened. */
  const come = useSharedValue(290);
  const wasOpen = useRef(open);
  /** The same after somebody paid; the content then also rises 18. */
  const lift = useSharedValue(0);
  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    if (!open) return;
    come.value = 0;
    come.value = go(290, 290, calm, linear);
  }, [open, calm, come]);

  const fill = useSharedValue(1);
  useEffect(() => {
    if (!paid) return;
    fill.value = 1;
    fill.value = go(0, TIME.paid, false, undefined, (finished) => {
      'worklet';
      if (!finished) return;
      lift.value = 1;
      lift.value = go(0, 320, false);
      scheduleOnRN(setWas, null);
    });
  }, [paid, fill, lift]);
  const on = person.on;
  const [saidOn, setSaidOn] = useState(on);
  const { news } = person;
  useEffect(() => {
    if (on === saidOn) return;
    setSaidOn(on);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    if (news) AccessibilityInfo.announceForAccessibility?.(news);
  }, [on, saidOn, news]);

  const move = useAnimatedStyle(() => ({ transform: [{ translateY: place.value - order }] }));
  const inside = useAnimatedStyle(() => ({
    opacity: Math.min(easeOut(part(come.value, 90, 290)), 1 - lift.value),
    transform: [{ translateY: 18 * lift.value }],
  }));
  const rise = useAnimatedStyle(() => ({ transform: [{ translateY: fill.value * (height + 40) }] }));

  const type = typeOf('person', measures);
  const size = fitAnton(name.toUpperCase(), type.fontSize ?? 42, measures.width * NAME);
  return (
    <On on={now.on}>
      <Animated.View style={[styles.card, { top: order, height: height + 40, backgroundColor: ground.bg }, move]} testID={`person-${id}`}>
        {first ? null : <Edge />}
        {open ? (
          <Animated.View style={[styles.inside, { top: strip, height: Math.max(0, room) }, inside]}>
            <Animated.ScrollView style={styles.all} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} nestedScrollEnabled>
              {now.content}
            </Animated.ScrollView>
            {now.foot ? <View style={styles.foot}>{now.foot}</View> : null}
          </Animated.View>
        ) : null}
        {paid ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.card, { backgroundColor: rising.bg }, rise]} /> : null}
        <Press label={`${name}, ${now.words}`} state={{ expanded: open }} haptic={!open} sink={1} onPress={() => onOpen(id)} style={[styles.strip, { height: strip }]} testID={`person-${id}-strip`}>
          <Words as="person" lines={1} style={[styles.name, { fontSize: size, maxWidth: measures.width * (NAME + 0.02) }]}>
            {name}
          </Words>
          <View style={styles.words}>
            {now.icon ? <Icon name={now.icon} weight={2.8} /> : null}
            <Words as="name" lines={1} adjustsFontSizeToFit minimumFontScale={0.7} align="right" style={styles.shrink}>
              {now.words}
            </Words>
          </View>
        </Press>
      </Animated.View>
    </On>
  );
}

const linear = (x: number) => {
  'worklet';
  return x;
};

const styles = StyleSheet.create({
  all: { flex: 1 },
  // Each card is laid out 1 below the last, for the order of TalkBack; `move` takes it back.
  card: { position: 'absolute', left: 0, right: 0, top: 0, borderTopLeftRadius: CORNER.block, borderTopRightRadius: CORNER.block },
  strip: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingHorizontal: BLOCK_SIDE },
  name: { flexShrink: 0 },
  words: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  shrink: { flexShrink: 1 },
  inside: { position: 'absolute', left: 0, right: 0 },
  content: { paddingHorizontal: BLOCK_SIDE, paddingBottom: 6 },
  foot: { paddingHorizontal: BLOCK_SIDE, paddingTop: 8, paddingBottom: 16 },
});
