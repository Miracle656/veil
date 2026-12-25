import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { AccessibilityInfo, BackHandler, StyleSheet, Text, View, type AccessibilityActionEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { useReduceMotion } from '../../../hooks/useReduceMotion';
import { BLOCK_SIDE, CORNER, HEAD, TIME } from '../../../theme/measures';
import { FACE, antonWidth } from '../../../theme/type';
import { On, useRolesOf, type GroundName } from '../ground';
import { Icon, type IconName } from '../Icon';
import { clamp, easeOut, go, mix, part } from '../motion';
import { Bars, TITLE_X, titleSize } from '../Screen';
import { useMeasures } from '../useMeasures';
import { typeOf, Words } from '../Words';
import { Edge } from './Edge';
import { DeckCardContext, type DeckCard } from './card';

/*
 * Strips that open into their screen and fall back.
 *
 * One number, `k`, is 0 in the deck and 1 open. A tap, a finger, Android's back and
 * the way back at the top all write it, on the UI thread; the card, the cards below
 * it, its name and the parts of its screen only read it. Nothing is laid out while a
 * card moves. The rules (when a finger opens, how long the rest takes) are in `rules`
 * below, where the tests read them.
 *
 * With expo-router: an open card is state of the screen the deck is in, not a route.
 * So Android's back closes the card first and only then the screen, what was typed or
 * scrolled in the screen behind stays, and other routes can be pushed over an open
 * card. A link opens a card with a parameter of that screen: see `useDeckLink`.
 */

export type DeckEntry = {
  id: string;
  /** The name on the strip, and the title of its screen. */
  name: string;
  on: GroundName;
  /** Under the name: what it does, in plain words. */
  line?: string;
  /** At the end of the line: what is yours in it, or a fixed fact. Not read yet, or nothing there: leave it out. */
  fact?: string;
  factIcon?: IconName;
  /** A line along its top edge, when what lies behind has the same colour. Between two cards of one colour it comes by itself. */
  edge?: boolean;
  /** Its screen: a `Screen` with a `Head` of the same name. Made when a finger comes down on the strip. */
  screen: () => ReactNode;
};

export type DeckHandle = {
  open: (id: string, how?: { atOnce?: boolean }) => void;
  close: () => void;
};

/** How far above the edge an open card stands, so its round corners are out of sight. */
export const LIFT = 32;

/** What a finger decides. Speeds in dp per ms, up is plus. */
export const rules = {
  /** Open, or back into the deck? A quick finger decides by itself; a slow one by how far it came. */
  opens(k: number, speed: number, wasOpen: boolean): boolean {
    'worklet';
    if (Math.abs(speed) > 0.4) return speed > 0;
    return wasOpen ? k > 0.75 : k > 0.25;
  },
  /** From part of the way it takes less time, but never less than 45%. */
  time(whole: number, distance: number): number {
    'worklet';
    return whole * Math.max(0.45, Math.sqrt(Math.abs(distance)));
  },
};

/** Where `count` equal strips stand between `top` and `floor` dp above the bottom. */
export function stripsAt({ height, top, floor, count }: { height: number; top: number; floor: number; count: number }): { ys: number[]; strip: number } {
  const strip = (height - floor - top) / count;
  return { ys: Array.from({ length: count }, (_, i) => top + Math.round(i * strip)), strip: Math.round(strip) };
}

type Moves = {
  k: SharedValue<number>;
  /** The card that is out, by its place in the deck; -1: none. */
  out: SharedValue<number>;
};

export function Deck({
  ref,
  cards,
  top,
  floor,
  children,
  progress,
  rise,
  lower,
  still = false,
  onOpen,
  onClosed,
  testID = 'deck',
}: {
  ref?: Ref<DeckHandle>;
  cards: DeckEntry[];
  /** Where the first strip begins, from the top of the screen. */
  top: number;
  /** What the strips leave free at the bottom. Left out: only Android's part. */
  floor?: number;
  /** The screen behind the deck. While a card is open it is not drawn and TalkBack cannot reach it. */
  children?: ReactNode;
  /** `k` for somebody else: the bar at the bottom goes down by (68 + inset + 4) x min(1, k x 1.6). */
  progress?: SharedValue<number>;
  /** Milliseconds since the cards began to come up from the edge: 40 apart, 400 each. Left out: they stand. */
  rise?: SharedValue<number>;
  /** All of them this much lower than where they stand: Home goes back to Basic, and they leave with the yellow. */
  lower?: SharedValue<number>;
  /** A picture of a deck: no finger, and no way back. `open` and `close` still work. */
  still?: boolean;
  onOpen?: (id: string) => void;
  onClosed?: (id: string) => void;
  testID?: string;
}) {
  const calm = useReduceMotion();
  const { height, bottom } = useMeasures();
  const { ys, strip } = stripsAt({ height, top, floor: floor ?? bottom, count: cards.length });

  const own = useSharedValue(0);
  const k = progress ?? own;
  const out = useSharedValue(-1);
  const moves = useMemo<Moves>(() => ({ k, out }), [k, out]);

  /** Whose screens exist; which card is out; which has arrived. */
  const [made, setMade] = useState<string[]>([]);
  const [up, setUp] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const falling = useRef(false);
  const upNow = useRef<string | null>(null);
  const held = useRef(new Set<string>());
  const strips = useRef(new Map<string, View>());

  const told = useRef({ onOpen, onClosed });
  useEffect(() => {
    told.current = { onOpen, onClosed };
  });

  // These are called from the UI thread as a card moves.
  const make = useCallback((id: string) => setMade((now) => (now.includes(id) ? now : [...now, id])), []);
  const leave = useCallback((id: string) => {
    if (upNow.current !== id && !held.current.has(id)) setMade((now) => now.filter((x) => x !== id));
  }, []);
  const took = useCallback(
    (id: string) => {
      falling.current = false;
      upNow.current = id;
      make(id);
      setUp(id);
    },
    [make],
  );
  const arrived = useCallback((id: string) => {
    setOpen(id);
    told.current.onOpen?.(id);
  }, []);
  const landed = useCallback(
    (id: string) => {
      if (upNow.current === id) {
        upNow.current = null;
        falling.current = false;
        setUp(null);
      }
      setOpen((now) => (now === id ? null : now));
      leave(id);
      back.current = id;
      told.current.onClosed?.(id);
    },
    [leave],
  );
  // TalkBack goes on at the strip of the card that was put back. Only once the strip can be
  // reached again: while its card was out it was hidden, and a focus on it would be lost.
  const back = useRef<string | null>(null);
  useEffect(() => {
    if (up !== null || open !== null || back.current === null) return;
    const strip = strips.current.get(back.current);
    back.current = null;
    if (!strip) return;
    const soon = setTimeout(() => AccessibilityInfo.sendAccessibilityEvent?.(strip, 'focus'), 160);
    return () => clearTimeout(soon);
  }, [up, open]);
  const falls = useCallback((now: boolean) => {
    falling.current = now;
  }, []);

  const ids = cards.map((c) => c.id).join('|');
  const to = useCallback(
    (i: number, target: 0 | 1, atOnce = false) => {
      'worklet';
      const id = ids.split('|')[i];
      scheduleOnRN(falls, target === 0);
      k.value = go(target, rules.time(target ? TIME.open : TIME.fall, target - k.value), calm || atOnce, undefined, (finished) => {
        'worklet';
        if (!finished) return;
        if (target === 1) scheduleOnRN(arrived, id);
        else {
          out.value = -1;
          scheduleOnRN(landed, id);
        }
      });
    },
    [ids, k, out, calm, falls, arrived, landed],
  );
  /** The card takes the way. False while another is still well on its own. */
  const take = useCallback(
    (i: number, whenever = false): boolean => {
      'worklet';
      const all = ids.split('|');
      // Most of the way up they can be pulled out; before that a finger would catch the wrong one.
      if (!whenever && rise && rise.value < 220) return false;
      if (out.value !== -1 && out.value !== i) {
        // A link may take the place of an open card; a finger may not.
        if (!whenever && k.value > 0.05) return false;
        cancelAnimation(k);
        k.value = 0;
        scheduleOnRN(landed, all[out.value]);
      }
      out.value = i;
      scheduleOnRN(took, all[i]);
      return true;
    },
    [ids, k, out, rise, landed, took],
  );

  const close = useCallback(() => {
    if (upNow.current === null || falling.current) return;
    falling.current = true;
    scheduleOnUI(() => {
      'worklet';
      if (out.value !== -1) to(out.value, 0);
    });
  }, [out, to]);
  useImperativeHandle(
    ref,
    () => ({
      open: (id, how) => {
        const i = ids.split('|').indexOf(id);
        if (i < 0) return;
        const atOnce = !!how?.atOnce;
        // Its screen is there before the card moves, however it was asked for.
        make(id);
        scheduleOnUI(() => {
          'worklet';
          if (take(i, true)) to(i, 1, atOnce);
        });
      },
      close,
    }),
    [ids, make, take, to, close],
  );

  // Android's back: the card first. While it falls, back does nothing more. Only for the screen in front.
  useFocusEffect(
    useCallback(() => {
      if (still) return;
      const heard = BackHandler.addEventListener('hardwareBackPress', () => {
        if (upNow.current === null) return false;
        close();
        return true;
      });
      return () => heard.remove();
    }, [still, close]),
  );

  const behind = useAnimatedStyle(() => ({ opacity: out.value !== -1 && k.value >= 1 ? 0 : 1 }));
  const hold = useCallback(
    (id: string, busy: boolean) => {
      if (busy) held.current.add(id);
      else held.current.delete(id);
    },
    [],
  );

  return (
    <View style={styles.all} testID={testID}>
      <Animated.View style={[styles.all, behind]} importantForAccessibility={open ? 'no-hide-descendants' : 'auto'} pointerEvents={up ? 'none' : 'auto'}>
        {children}
      </Animated.View>
      <View style={styles.deck} pointerEvents="box-none">
        {cards.map((card, i) => (
          <Card
            key={card.id}
            card={card}
            i={i}
            y={ys[i]}
            strip={strip}
            edge={card.edge || (i > 0 && cards[i - 1].on === card.on)}
            moves={moves}
            rise={rise}
            lower={lower}
            still={still}
            made={made.includes(card.id)}
            out={up === card.id}
            open={open === card.id}
            behind={open !== null && open !== card.id}
            make={make}
            leave={leave}
            take={take}
            to={to}
            close={close}
            hold={hold}
            strips={strips}
          />
        ))}
      </View>
    </View>
  );
}

type CardProps = {
  card: DeckEntry;
  i: number;
  y: number;
  strip: number;
  edge: boolean;
  moves: Moves;
  rise?: SharedValue<number>;
  lower?: SharedValue<number>;
  still: boolean;
  made: boolean;
  out: boolean;
  open: boolean;
  behind: boolean;
  make: (id: string) => void;
  leave: (id: string) => void;
  take: (i: number) => boolean;
  to: (i: number, target: 0 | 1) => void;
  close: () => void;
  hold: (id: string, busy: boolean) => void;
  strips: { current: Map<string, View> };
};

const Card = memo(function Card({ card, i, y, strip, edge, moves, rise, lower, still, made, out: isOut, open, behind, make, leave, take, to, close, hold, strips }: CardProps) {
  const { id, name, on, line, fact } = card;
  const { k, out } = moves;
  const ground = useRolesOf(on);
  const measures = useMeasures();
  const { width, height, top: status, small, narrow, text } = measures;
  const [headOn, setHead] = useState<GroundName>(on);
  const head = useRolesOf(headOn);

  // ── The finger ──────────────────────────────────────────────────────────
  const pressed = useSharedValue(0);
  const from = useSharedValue(0);
  const wasOpen = useSharedValue(false);
  const last = useSharedValue(0);
  const lastAt = useSharedValue(0);
  const mine = useSharedValue(false);
  const way = y + LIFT;

  const { strip: onStrip, pull } = useMemo(() => {
    // 'worklet' by hand: these chains do not all begin with Gesture, so the compiler does not see them.
    const drag = () =>
      Gesture.Pan()
        .enabled(!still)
        .onStart(() => {
          'worklet';
          mine.value = take(i);
          if (!mine.value) return;
          cancelAnimation(k);
          from.value = k.value;
          wasOpen.value = k.value > 0.5;
          last.value = 0;
          lastAt.value = Date.now();
        })
        .onUpdate((e) => {
          'worklet';
          if (!mine.value) return;
          if (Math.abs(e.translationY - last.value) > 0.5) {
            last.value = e.translationY;
            lastAt.value = Date.now();
          }
          k.value = clamp(from.value - e.translationY / way);
        })
        .onEnd((e) => {
          'worklet';
          if (!mine.value) return;
          mine.value = false;
          // A finger that has stopped has no speed, whatever it did before.
          const speed = Date.now() - lastAt.value > 80 ? 0 : -e.velocityY / 1000;
          to(i, rules.opens(k.value, speed, wasOpen.value) ? 1 : 0);
        });
    const tap = Gesture.Tap()
      .enabled(!still)
      .maxDuration(10_000)
      .maxDistance(8)
      .onEnd((_e, ok) => {
          'worklet';
        if (ok && take(i)) to(i, 1);
      });
    const touch = drag()
      .activeOffsetY([-8, 8])
      .onBegin(() => {
          'worklet';
        pressed.value = go(1, TIME.press, false);
        scheduleOnRN(make, id);
      })
      .onFinalize(() => {
          'worklet';
        pressed.value = go(0, TIME.press, false);
        if (out.value !== i) scheduleOnRN(leave, id);
      })
      .withTestId(`strip-${id}`);
    return { strip: Gesture.Race(touch, tap), pull: drag().activeOffsetY(8).withTestId(`pull-${id}`) };
  }, [still, i, id, way, k, out, take, to, make, leave, pressed, from, wasOpen, last, lastAt, mine]);

  // ── What follows k ──────────────────────────────────────────────────────
  const place = useDerivedValue(() => {
    const up = rise ? mix(height - (small ? 40 : 20), y, easeOut((rise.value - i * 40) / 400)) : y;
    const stands = up + (lower ? lower.value : 0);
    if (out.value === i) return mix(stands, -LIFT, k.value);
    if (out.value !== -1 && i > out.value) return stands + (height - (y - (i - out.value - 1) * strip) + 40) * clamp(k.value * 1.3);
    return stands;
  });
  const move = useAnimatedStyle(() => {
    const covered = out.value !== -1 && out.value !== i && k.value >= 1;
    const waiting = rise ? rise.value <= i * 40 : false;
    return { opacity: covered || waiting ? 0 : 1, transform: [{ translateY: place.value - i - 1 }] };
  });
  const type = typeOf('strip', measures);
  const size = type.fontSize ?? 46;
  const lineHigh = type.lineHeight ?? 54;
  // On a narrow phone with large text these two stop at 17 and 18: the strip has no more room.
  const lineMost = narrow ? 17 / 15 : 1.3;
  const factMost = narrow ? 18 / 16 : 1.3;
  const under = line ? 19 * Math.min(text, lineMost) : 0;
  const start = Math.max(0, (strip - lineHigh - under) / 2 - (small ? 1 : 0));
  const scale = titleSize(name, measures) / size;
  const down = LIFT + status + HEAD / 2 - (start + lineHigh / 2);
  const words = useAnimatedStyle(() => {
    const at = out.value === i ? k.value : 0;
    return {
      transform: [{ translateX: (TITLE_X - BLOCK_SIDE) * at }, { translateY: down * at - 3 * pressed.value * (1 - at) }, { scale: mix(1, scale, at) }],
    };
  });
  // The head of an open card can have another colour than the card ("Perps", short): the name takes its colour half way.
  const [half, setHalf] = useState(false);
  useAnimatedReaction(
    () => out.value === i && k.value >= 0.5,
    (is, was) => {
      if (is !== was && (is || was)) scheduleOnRN(setHalf, is);
    },
  );
  const lines = useAnimatedStyle(() => ({
    opacity: out.value === i ? 1 - part(k.value, 0, 0.16) : 1,
    transform: [{ translateY: -3 * pressed.value }],
  }));

  // The clock changes colour when the card has come to 40% of the status bar.
  const [over, setOver] = useState(false);
  useAnimatedReaction(
    () => out.value === i && place.value < status * 0.4,
    (is, was) => {
      if (is !== was && (is || was)) scheduleOnRN(setOver, is);
    },
  );

  const context = useMemo<DeckCard>(
    () => ({ id, on, k, open, close, pull: still ? null : pull, setHead, hold: (busy) => hold(id, busy) }),
    [id, on, k, open, close, still, pull, hold],
  );
  const nameWide = antonWidth(name.toUpperCase()) * size;

  return (
    <On on={on}>
      <Animated.View
        style={[styles.card, { top: i, height: height + 40, backgroundColor: ground.bg }, move]}
        importantForAccessibility={behind ? 'no-hide-descendants' : 'auto'}
        pointerEvents="box-none"
        testID={`card-${id}`}
      >
        {over && !still ? <Bars on={headOn} /> : null}
        {edge ? <Edge /> : null}
        {made ? (
          <View
            collapsable={false}
            style={[styles.tool, { width, height }]}
            pointerEvents={isOut ? 'box-none' : 'none'}
            // Until it has arrived TalkBack is still in the deck.
            importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
          >
            <DeckCardContext.Provider value={context}>{card.screen()}</DeckCardContext.Provider>
          </View>
        ) : null}
        <GestureDetector gesture={onStrip}>
          <View
            ref={(view) => {
              if (view) strips.current.set(id, view);
              else strips.current.delete(id);
            }}
            collapsable={false}
            style={[styles.strip, { height: strip }]}
            pointerEvents={isOut ? 'none' : 'auto'}
            accessible={!isOut}
            // With this the strip keeps a finger that explores with TalkBack, and it does not go on to the card behind.
            focusable={!isOut && !still}
            importantForAccessibility={isOut ? 'no-hide-descendants' : 'yes'}
            accessibilityRole="button"
            accessibilityLabel={isOut ? undefined : [name, line, fact].filter(Boolean).map((x) => `${x}`.replace(/[.?]?$/, (end) => end || '.')).join(' ')}
            accessibilityActions={ACTIVATE}
            onAccessibilityAction={(e: AccessibilityActionEvent) => {
              if (e.nativeEvent.actionName !== 'activate') return;
              make(id);
              scheduleOnUI(() => {
                'worklet';
                if (take(i)) to(i, 1);
              });
            }}
            testID={`strip-${id}`}
          >
            {/* It takes the finger, for the strip: over a child that takes none, Android's strip
                keeps quiet, and TalkBack said nothing to a finger that lay on these words. */}
            <Animated.View style={[styles.lines, { top: start }, lines]}>
              <View style={[styles.fact, { height: lineHigh, marginLeft: nameWide + 12 }]}>
                {fact && card.factIcon ? <Icon name={card.factIcon} weight={2.8} /> : null}
                {fact ? (
                  <Words as={narrow ? 'label' : 'name'} lines={1} align="right" adjustsFontSizeToFit minimumFontScale={0.75} maxFontSizeMultiplier={factMost} style={styles.shrink}>
                    {fact}
                  </Words>
                ) : null}
              </View>
              {line ? (
                <Words as="detail" muted lines={1} maxFontSizeMultiplier={lineMost} style={styles.line}>
                  {line}
                </Words>
              ) : null}
            </Animated.View>
          </View>
        </GestureDetector>
        <Animated.View pointerEvents="none" style={[styles.name, { top: start }, words]} importantForAccessibility="no-hide-descendants">
          <Text maxFontSizeMultiplier={1} numberOfLines={1} style={[styles.letters, { fontSize: size, lineHeight: lineHigh, color: half ? head.text : ground.text }]}>
            {name.toUpperCase()}
          </Text>
        </Animated.View>
      </Animated.View>
    </On>
  );
});

/**
 * A link to a card: `/dashboard?tool=yield` opens Home with Yield open. The parameter
 * is taken away once it is used, so the same link works a second time.
 */
export function useDeckLink(deck: { current: DeckHandle | null }, param = 'tool', before?: (id: string) => void): void {
  const router = useRouter();
  const asked = useLocalSearchParams()[param];
  const id = typeof asked === 'string' ? asked : undefined;
  const first = useRef(before);
  useEffect(() => {
    first.current = before;
  });
  useEffect(() => {
    if (!id || !deck.current) return;
    first.current?.(id);
    deck.current.open(id, { atOnce: true });
    router.setParams({ [param]: undefined });
  }, [id, deck, param, router]);
}

const ACTIVATE = [{ name: 'activate' as const }];

const styles = StyleSheet.create({
  all: { flex: 1 },
  // TalkBack goes by where things are laid out and does not see them moved, so the deck
  // begins 1 below the screen behind it and each card 1 below the last. `move` takes it back.
  deck: { position: 'absolute', left: 0, right: 0, top: 1, bottom: 0 },
  card: { position: 'absolute', left: 0, right: 0, borderTopLeftRadius: CORNER.block, borderTopRightRadius: CORNER.block },
  // A layer of its own: what is raised inside a screen stays under the name.
  tool: { position: 'absolute', left: 0, top: LIFT, zIndex: 0 },
  strip: { position: 'absolute', left: 0, right: 0, top: 0, zIndex: 1 },
  lines: { position: 'absolute', left: BLOCK_SIDE, right: BLOCK_SIDE },
  fact: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  shrink: { flexShrink: 1 },
  line: { lineHeight: 19 },
  name: { position: 'absolute', left: BLOCK_SIDE, zIndex: 2, transformOrigin: 'left center' },
  letters: { fontFamily: FACE.anton, includeFontPadding: false },
});
