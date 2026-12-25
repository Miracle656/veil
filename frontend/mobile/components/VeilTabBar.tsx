import { useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';

import { useNetwork } from '../hooks/useNetwork';
import { getWalletMode, subscribeToWalletMode } from '../lib/walletMode';
import { TAB_BAR } from '../theme/measures';
import { homeBar } from './home/paint';
import { Icon, LAYER, On, Press, useInFront, useLowest, useMeasures, useRolesOf, Words, type GroundName, type IconName } from './kit';

/** The four places of the app, in order. What is pushed over them has no bar. */
const PLACES: readonly { route: string; name: string; icon: IconName; on: GroundName }[] = [
  { route: 'dashboard', name: 'Home', icon: 'home', on: 'page' },
  { route: 'services', name: 'Services', icon: 'services', on: 'sand' },
  { route: 'activity', name: 'Activity', icon: 'activity', on: 'page' },
  { route: 'agent', name: 'Agent', icon: 'agent', on: 'lilac' },
];
/** Addresses of the tabs that are not places: they lead somewhere else by themselves. */
const WITHOUT = ['earn', 'prover-spike'];

/**
 * The bar at the bottom. It has the colour of the block it stands on, so on Home it
 * turns gold as the yellow comes, and ink when the last card stands on it. While a
 * card is out it is below the screen. It gives way to the keyboard.
 */
export function VeilTabBar({ state, navigation }: Pick<BottomTabBarProps, 'state' | 'navigation'>) {
  const { bottom } = useMeasures();
  const { networkName } = useNetwork();
  const { height: keys } = useReanimatedKeyboardAnimation();
  const at = state.routes[state.index]?.name;
  const home = at === 'dashboard';
  const defi = useSyncExternalStore(subscribeToWalletMode, getWalletMode, getWalletMode) === 'defi';
  const { k, gold, ink } = homeBar;
  const high = TAB_BAR + bottom;
  // Below the screen while a card is out, and out of the way of the keyboard.
  const away = useAnimatedStyle(() => ({ transform: [{ translateY: Math.max(Math.min(high + 4, -keys.value), home ? (high + 4) * Math.min(1, k.value * 1.6) : 0) }] }));
  const place = PLACES.find(({ route }) => route === at)?.on ?? 'page';
  // The sand of Services is the block of what is paid in naira, which is there with real money only.
  const on = place === 'sand' && networkName !== 'mainnet' ? 'page' : place;
  const front = useInFront();
  // In DeFi the last card stands there, and it is ink.
  useLowest(!front || WITHOUT.includes(at) ? null : home && defi ? 'ink' : on, LAYER.bar);
  if (WITHOUT.includes(at)) return null;

  return (
    <Animated.View style={[styles.bar, { height: high }, away]} testID="tab-bar">
      <Face on={on} at={at} high={high} />
      {home ? (
        <>
          <Face on="gold" at={at} high={high} part={gold} />
          <Face on="ink" at={at} high={high} part={ink} />
        </>
      ) : null}
      <View style={[styles.places, { height: TAB_BAR }]} accessibilityRole="tablist">
        {PLACES.map(({ route, name }) => (
          <Press
            key={route}
            role="tab"
            label={name}
            state={{ selected: route === at }}
            onPress={() => {
              if (route !== at) navigation.navigate(route);
            }}
            style={styles.place}
            testID={`tab-${route}`}
          />
        ))}
      </View>
    </Animated.View>
  );
}

/** The bar in one colour. Home lays three over each other, and only how much is seen of each changes. */
function Face({ on, at, high, part }: { on: GroundName; at: string; high: number; part?: SharedValue<number> }) {
  const ground = useRolesOf(on);
  const seen = useAnimatedStyle(() => ({ opacity: part ? part.value : 1 }));
  const chosen = ground.dark ? ground.button : ground.text;
  return (
    <On on={on}>
      <Animated.View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        style={[styles.face, { height: high, backgroundColor: ground.bg, borderTopColor: ground.line }, seen]}
      >
        {PLACES.map(({ route, name, icon }) => {
          const here = route === at;
          return (
            <View key={route} style={styles.place}>
              {here ? <View style={[styles.mark, { backgroundColor: chosen }]} /> : null}
              <Icon name={icon} weight={here ? 2.3 : 1.7} color={here ? chosen : ground.muted} />
              <Words as="bar" lines={1} color={here ? chosen : ground.muted} style={here && styles.here}>
                {name}
              </Words>
            </View>
          );
        })}
      </Animated.View>
    </On>
  );
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  face: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', paddingHorizontal: 12, borderTopWidth: 1 },
  places: { flexDirection: 'row', paddingHorizontal: 12 },
  place: { flex: 1, height: TAB_BAR, alignItems: 'center', justifyContent: 'center', gap: 4 },
  mark: { position: 'absolute', top: -1, width: 28, height: 3, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 },
  here: { fontFamily: 'Inter_600SemiBold' },
});
