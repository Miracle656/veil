// Also imported from index.js, which runs before expo-router builds its route
// tree — that is the one that matters, because route modules are required
// during enumeration, before this file's body ever executes. Kept here too so
// the shims cannot go missing if the entry point is ever changed back.
import '../lib/polyfills';

import { useEffect } from 'react';
import { Stack } from 'expo-router';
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
import { usePushRegistration } from '../hooks/usePushRegistration';
import { useOutboxReplay } from '../hooks/useOutboxReplay';
import { ConnectivityProvider } from '../lib/connectivity';
import { hydrateNetwork } from '../lib/network';
import { registerActivityCheck } from '../lib/backgroundActivity';
import { hydrateLockSettings, noteTouch } from '../lib/appLock';
import { cancelOldGreetings } from '../lib/oldGreetings';
import {
  configureNotificationChannel,
  configureNotificationHandler,
  keepOldNotificationAnswer,
} from '../lib/notifications';
import { ConnectivityGate } from '../components/ConnectivityGate';
import { StartGate } from '../components/StartGate';
import { WalletConnectApprovalModal } from '../components/WalletConnectApprovalModal';
import { BrandSplash } from '../components/BrandSplash';
import { readAhead } from '../components/home/useHome';
import { LAYER, useLowest } from '../components/kit/lowest';
import { afterDrawing } from '../components/start/clocks';
import { WhatsNew } from '../components/whatsnew/WhatsNew';
import { WalletProvider } from '../components/WalletProvider';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { initSentry } from '../lib/sentry';
import { useTransitions } from '../lib/transitions';
import { noteOpened } from '../lib/whatsNew';

// Hold the native splash screen until the brand fonts are ready, so the UI
// never flashes a system font on first paint.
SplashScreen.preventAutoHideAsync();
// The app draws the same mark in the same place, so Android's picture goes at once: a fade
// would leave its mark standing while ours is already on its way to the corner.
SplashScreen.setOptions({ duration: 0, fade: false });

export default function RootLayout() {
  const { colors, isDark } = useTheme();
  const transitions = useTransitions();
  useLowest('page', LAYER.app);
  const [fontsLoaded, fontError] = useFonts(fontAssets);

  useEffect(() => {
    if (!fontsLoaded && !fontError) return;
    return afterDrawing(() => void SplashScreen.hideAsync());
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
    // the app is in the foreground. Permission is NOT requested here: a prompt
    // on first launch, before the user has a wallet, is one that gets refused.
    // usePushRegistration (in NotificationGate) asks once a wallet exists, for
    // local and remote notifications alike (#1273).
    configureNotificationHandler();
    // Android takes heads-up behaviour from the channel, so it has to exist
    // before the first notification is posted.
    void configureNotificationChannel();
    // Earlier versions left greetings waiting on the phone. Taken back at the
    // first start of this one; nothing new is scheduled.
    void cancelOldGreetings();
    void keepOldNotificationAnswer();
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
    <GestureHandlerRootView
      style={[styles.root, { backgroundColor: colors.background }]}
      onStartShouldSetResponderCapture={seeTouch}
    >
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
        {/* Nothing below this exists until the phone's lock has been answered. */}
        <StartGate whileLocked={readAhead}>
        <BottomSheetModalProvider>
          <ConnectivityProvider>
            <WalletProvider>
              <ConnectivityGate />
              <OutboxReplayGate />
              <InactivityLockGate />
              <NotificationGate />
              <Stack
                screenOptions={{
                  headerShown: false,
                  animation: transitions.stack,
                  // Painted behind every route, so a screen that is still loading (or
                  // shorter than the viewport) never shows the opposite theme.
                  contentStyle: { backgroundColor: colors.background },
                }}
              >
                {/* Home and the welcome screen take the opening screen's place, so
                    they fade in. Everything after them slides. */}
                <Stack.Screen name="(tabs)" options={{ animation: transitions.cover }} />
                <Stack.Screen name="(onboarding)" options={{ animation: transitions.cover }} />
                {/* Privacy sub-navigator — shield / private-send / unshield. */}
                <Stack.Screen name="privacy" />
                <Stack.Screen
                  name="lock"
                  options={{ animation: transitions.lock, gestureEnabled: false }}
                />
                <Stack.Screen name="offline" options={{ animation: transitions.cover }} />
              </Stack>
              {/* Mounted once at the root so a dApp request is presented for approval
              no matter which screen the user is on. */}
              <WalletConnectApprovalModal />
              {/* Over Home, once for each release (lib/whatsNew.ts). Under the cover. */}
              <WhatsNew />
            </WalletProvider>
          </ConnectivityProvider>
        </BottomSheetModalProvider>
        </StartGate>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        </KeyboardProvider>
        {/* The opening: the mark on #0F0F0F, until the first screen is there; then
            it goes to its corner while that screen comes up. It is here, last,
            so it paints above everything. */}
        <BrandSplash onDone={noteOpened} />
      </SafeAreaProvider>
      </ErrorBoundary>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});

/** Sees every touch before the screen does, for the idle lock, and takes none. */
function seeTouch(): boolean {
  noteTouch();
  return false;
}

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
  // Asks for notification permission and registers for remote push, but only
  // once the user is in the tabs with a wallet — never on first launch (#1273).
  usePushRegistration();
  return null;
}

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
