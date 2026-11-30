// Also imported from index.js, which runs before expo-router builds its route
// tree — that is the one that matters, because route modules are required
// during enumeration, before this file's body ever executes. Kept here too so
// the shims cannot go missing if the entry point is ever changed back.
import '../lib/polyfills';

import { useEffect, useRef } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { StyleSheet } from 'react-native';

import { fontAssets } from '../theme/typography';
import { useTheme } from '../hooks/useTheme';
import { useInactivityLock } from '../hooks/useInactivityLock';
import { useNotifications } from '../hooks/useNotifications';
import { useOutboxReplay } from '../hooks/useOutboxReplay';
import { ConnectivityProvider, useConnectivity } from '../lib/connectivity';
import { hydrateNetwork } from '../lib/network';
import { registerActivityCheck } from '../lib/backgroundActivity';
import { hydrateLockSettings } from '../lib/appLock';
import { scheduleSeasonalGreetings } from '../lib/seasonalGreetings';
import {
  configureNotificationChannel,
  configureNotificationHandler,
  requestNotificationPermissions,
  setAppLocked,
} from '../lib/notifications';
import { WalletConnectApprovalModal } from '../components/WalletConnectApprovalModal';
import { BrandSplash } from '../components/BrandSplash';
import { WalletProvider } from '../components/WalletProvider';
import { BootnodeBanner } from '../components/BootnodeBanner';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { initSentry } from '../lib/sentry';
import { useTransitions } from '../lib/transitions';

// Hold the native splash screen until the brand fonts are ready, so the UI
// never flashes a system font on first paint.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const { colors, isDark } = useTheme();
  const transitions = useTransitions();
  const [fontsLoaded, fontError] = useFonts(fontAssets);

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  // Paint the native window background to match the in-app theme.
  //
  // Android draws the gesture navigation bar over the app rather than beside
  // it, and what shows through is the *window* background — which Android sets
  // from the OS colour scheme, not from Veil's. Anyone running the phone in
  // light mode with Veil pinned to dark got a white band under the tab bar,
  // because the window beneath was still the light theme's.
  //
  // Stack's `contentStyle` below cannot reach this: it paints inside the
  // navigator, and the strip in question is outside it.
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background);
  }, [colors.background]);

  // Apply any persisted network override before the first screen reads
  // getNetwork(). Without this the app always starts on the build-time network
  // and a saved choice would only take effect after the user re-picked it.
  useEffect(() => {
    void hydrateNetwork();
    // Same reason as the network override: without this the app starts on the
    // defaults and a saved lock timeout only takes effect once re-picked.
    void hydrateLockSettings();
    // Configure local notifications: the handler decides how they appear when
    // the app is in the foreground; permissions are requested once per install.
    configureNotificationHandler();
    // Android takes heads-up behaviour from the channel, so it has to exist
    // before the first notification is posted.
    void configureNotificationChannel();
    // A greeting on Christmas Day and New Year's Day, scheduled on the phone
    // ahead of time. After the permission answer, never before: it does not
    // ask for permission itself.
    void requestNotificationPermissions()
      .catch(() => false)
      .then(() => scheduleSeasonalGreetings());
    // Check for payments while the app is closed, so a notification does not
    // wait for the next time the user opens it.
    void registerActivityCheck();
    // Crash reporting is opt-in and silent without a DSN (#442); this picks up
    // the stored choice, or does nothing on a build that was never configured.
    void initSentry();
  }, []);

  // Keep the splash screen up (render nothing) until the fonts resolve — either
  // loaded, or failed, in which case we fall back to system fonts rather than
  // blocking the app forever.
  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    // GestureHandlerRootView + BottomSheetModalProvider are required by the
    // @gorhom bottom sheets used for the transaction detail surface.
    // The background is applied here, not in `styles.root`, because it has to
    // follow the in-app theme rather than a value frozen at module load. This
    // is the app's own outermost view: painting it means the dark screen
    // reaches the bottom of the display even if the native window beneath is
    // still light, which is belt-and-braces alongside the SystemUI call above.
    <GestureHandlerRootView style={[styles.root, { backgroundColor: colors.background }]}>
      {/* The app's global error boundary (#442). Outermost stateful component
          on purpose: it sits above the providers as well as the navigator, so a
          throw from either becomes the fallback instead of a white screen — and
          nothing inside it is near a signing path, so the fallback can promise
          the wallet is untouched. */}
      <ErrorBoundary>
      <SafeAreaProvider>
        {/* The app is edge-to-edge, which means Android no longer resizes the
            window when the keyboard opens — so React Native's own
            KeyboardAvoidingView has nothing to react to and silently does
            nothing. This provider reads the real inset from the platform,
            which is the only thing that still tells the truth once the window
            stops changing size. */}
        <KeyboardProvider>
        <BottomSheetModalProvider>
          <ConnectivityProvider>
            <WalletProvider>
              <BootnodeBanner />
              <ConnectivityGate />
              <OutboxReplayGate />
              <InactivityLockGate />
              <NotificationGate />
              <LockStateTracker />
              <Stack
                screenOptions={{
                  headerShown: false,
                  animation: transitions.stack,
                  // Painted behind every route, so a screen that is still loading (or
                  // shorter than the viewport) never shows the opposite theme.
                  contentStyle: { backgroundColor: colors.background },
                }}
              >
                {/* Privacy sub-navigator — shield / private-send / unshield. */}
                <Stack.Screen name="privacy" />
                <Stack.Screen name="lock" options={{ animation: transitions.lock }} />
                <Stack.Screen name="offline" options={{ animation: transitions.cover }} />
              </Stack>
              {/* Mounted once at the root so a dApp request is presented for approval
              no matter which screen the user is on. */}
              <WalletConnectApprovalModal />
              <StatusBar style={isDark ? 'light' : 'dark'} />
            </WalletProvider>
          </ConnectivityProvider>
        </BottomSheetModalProvider>
        </KeyboardProvider>
        {/* The opening screen: the mark, the name, "from Divinity Labs". It sits
            over the app while the app starts underneath, and removes itself
            after about a second. It is here, last, so it paints above
            everything, and inside SafeAreaProvider because it reads the
            bottom inset. */}
        <BrandSplash />
      </SafeAreaProvider>
      </ErrorBoundary>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});

/**
 * Arms the inactivity/background auto-lock. Rendered as a sibling of the
 * navigator, like {@link ConnectivityGate}, so the hook can use the router.
 */
function InactivityLockGate() {
  useInactivityLock();
  return null;
}

/**
 * Monitors the activity feed and fires local notifications for new incoming
 * transfers. Rendered at the root so it stays active regardless of which
 * screen is visible.
 */
function NotificationGate() {
  useNotifications();
  return null;
}

/**
 * Tracks the current route and updates the module-level lock flag in
 * `notifications.ts` so that notification content respects the lock state.
 */
function LockStateTracker() {
  const segments = useSegments();
  useEffect(() => {
    setAppLocked(segments[0] === 'lock');
  }, [segments]);
  return null;
}

/**
 * Pushes the offline screen when connectivity drops and pops it again when it
 * returns, so the route the user was on is preserved underneath. Rendered as a
 * sibling of the navigator rather than around it, so it can use the router.
 */
/**
 * Replays the SDK's Stellar transaction outbox when connectivity returns.
 *
 * The SDK only auto-replays off `window.addEventListener('online')`, which
 * never fires under React Native, so without this mount a transaction queued
 * while offline would sit in AsyncStorage until something replayed it by hand.
 * It needs both ConnectivityProvider and WalletProvider in scope and renders
 * nothing, so it belongs here with the other gates rather than in a screen.
 */
function OutboxReplayGate() {
  useOutboxReplay();
  return null;
}

function ConnectivityGate() {
  const { isOnline } = useConnectivity();
  const router = useRouter();
  const segments = useSegments();

  // Only pop the offline screen if this gate is what pushed it.
  const pushedRef = useRef(false);
  const isOnOfflineRoute = segments[0] === 'offline';

  useEffect(() => {
    if (!isOnline) {
      if (!isOnOfflineRoute && !pushedRef.current) {
        pushedRef.current = true;
        router.push('/offline');
      }
      return;
    }

    // Leave whenever the screen is showing, not only when this gate pushed it
    // and there is somewhere to go back to. On a cold start while offline there
    // is no history, so `back()` did nothing and the screen stayed up for good.
    if (pushedRef.current || isOnOfflineRoute) {
      pushedRef.current = false;
      if (isOnOfflineRoute) {
        if (router.canGoBack()) router.back();
        else router.replace('/');
      }
    }
  }, [isOnOfflineRoute, isOnline, router]);

  return null;
}
