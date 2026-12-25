import { Tabs } from 'expo-router';

import { VeilTabBar } from '../../components/VeilTabBar';
import { useTransitions } from '../../lib/transitions';

/**
 * The four places at the bottom: Home, Services, Activity, Agent (components/VeilTabBar.tsx).
 * Android's back leads from each to Home, and from Home out of the app. The others here
 * are addresses without a place of their own: they have no bar and lead back by themselves.
 */
export default function TabsLayout() {
  const transitions = useTransitions();
  return (
    <Tabs backBehavior="firstRoute" tabBar={(props) => <VeilTabBar {...props} />} screenOptions={{ headerShown: false, animation: transitions.tab }}>
      <Tabs.Screen name="dashboard" options={{ title: 'Home' }} />
      <Tabs.Screen name="services" options={{ title: 'Services' }} />
      <Tabs.Screen name="activity" options={{ title: 'Activity' }} />
      <Tabs.Screen name="agent" options={{ title: 'Agent' }} />
      <Tabs.Screen name="earn" options={{ href: null }} />
      <Tabs.Screen name="prover-spike" options={{ href: null }} />
    </Tabs>
  );
}
