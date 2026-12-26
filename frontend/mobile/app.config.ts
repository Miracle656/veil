import type { ExpoConfig } from 'expo/config';

import splash from './lib/splash.json';

/**
 * Expo config, replacing `app.json` so the deep-linking surface can carry the
 * reasoning behind it.
 *
 * The values below are duplicated from `lib/deepLinks.ts` rather than imported:
 * Expo transpiles this file on its own and then `require`s it, so a relative
 * import of a sibling TypeScript module fails to resolve at config-load time.
 * (A JSON file does resolve, which is how the splash takes its size and colour
 * from `lib/splash.json`, the same file the app's own opening screen reads.)
 * `lib/__tests__/appConfig.test.ts` asserts the two stay in agreement — the
 * config and the resolver drifting apart is exactly how deep links break
 * silently.
 *
 * Universal links additionally require the two verification files served by the
 * wallet web app from `frontend/wallet/public/.well-known/`; see
 * `frontend/mobile/README.md` for the values to fill in before a store build.
 */

/** Custom URL scheme registered by the app. Mirrors `DEEP_LINK_SCHEME`. */
const DEEP_LINK_SCHEME = 'veil';

/** Hosts claimed as universal / app links. Mirrors `ASSOCIATED_DOMAINS`. */
const ASSOCIATED_DOMAINS = ['app.useveilapp.xyz'];

/** SEP-7 URI scheme, without the trailing colon. Mirrors `SEP7_SCHEME`. */
const SEP7_SCHEME = 'web+stellar';

const BUNDLE_IDENTIFIER = 'xyz.veil.wallet';

/**
 * Paths claimed as universal / app links. Kept narrow on purpose: every path
 * listed here stops opening in the browser once the app is installed, so the
 * marketing site and docs must keep working as web pages.
 */
const LINKED_PATHS = ['pay', 'send', 'receive', 'create-wallet', 'link-discord', 'claim'];
/** The pages of a money link. The whole path, and not its beginning: /manifest.json begins with /m too. */
const LINKED_PAGES = ['m', 'mt'];

/**
 * A build that is given to people, as opposed to one for development or tests.
 * EAS sets APP_ENV from the profile in eas.json before it writes the Android
 * project: `community`, `production` and `preview` are for people. On a computer
 * it is not set, and the build keeps the emulator's processors and Expo's tools.
 */
const FOR_PEOPLE = process.env.APP_ENV === 'production' || process.env.APP_ENV === 'preview';

/**
 * Launcher shortcuts. Mirrors `READ_ONLY_ACTIONS` in `lib/voice/actions.ts`,
 * which explains what they are and what they must never do.
 */
const ANDROID_SHORTCUTS = [
  { id: 'balance', shortLabel: 'Balance', longLabel: 'Show my balance', url: `${DEEP_LINK_SCHEME}://dashboard` },
  { id: 'price', shortLabel: 'XLM price', longLabel: 'Show the XLM price', url: `${DEEP_LINK_SCHEME}://token/XLM` },
];

const config: ExpoConfig = {
  name: 'Veil',
  slug: 'veil-mobile',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  // `veil://` is the app's own scheme; `web+stellar:` is claimed so SEP-7
  // payment requests (backlog #38) open here too. Expo turns both into
  // CFBundleURLTypes on iOS and BROWSABLE intent filters on Android at prebuild.
  scheme: [DEEP_LINK_SCHEME, SEP7_SCHEME],
  userInterfaceStyle: 'automatic',
  ios: {
    icon: './assets/expo.icon',
    bundleIdentifier: BUNDLE_IDENTIFIER,
    // Two separate claims over the same hosts, and both are required:
    // `applinks:` routes https URLs into the app, while `webcredentials:` is
    // what lets iOS offer a passkey scoped to that domain as the relying party.
    // Universal links work without the second one, but passkey registration
    // and assertion do not.
    associatedDomains: ASSOCIATED_DOMAINS.flatMap((domain) => [
      `applinks:${domain}`,
      `webcredentials:${domain}`,
    ]),
  },
  android: {
    package: BUNDLE_IDENTIFIER,
    // Draw behind the system bars.
    //
    // Without this Android paints the navigation bar itself, from the platform
    // theme rather than ours — a white strip under the tab bar that stayed
    // white in dark mode, because it was never Veil drawing it. No JS-side fix
    // reaches it: SystemUI.setBackgroundColorAsync sets the root view, and the
    // navigator's contentStyle paints inside the navigator; the strip is
    // outside both.
    //
    // Edge-to-edge makes the bar transparent and lets the app's own background
    // show through, so it follows the in-app theme automatically — including
    // when the user pins dark on a light phone, which a static
    // androidNavigationBar colour could not do. Every screen already insets
    // through SafeAreaView/Screen, so nothing ends up underneath it.
    edgeToEdgeEnabled: true,
    // The window background beneath React's own views.
    //
    // Without this it follows the phone's light mode, and edge-to-edge makes
    // the navigation bar transparent, so white shows through as a strip at the
    // bottom even though every screen paints dark. The splash is this colour
    // too, so nothing flashes between the two.
    //
    // Native: takes effect on the next build, not on a JS reload.
    backgroundColor: '#0F0F0F',
    adaptiveIcon: {
      backgroundColor: '#0F0F0F',
      foregroundImage: './assets/images/android-icon-foreground.png',
      backgroundImage: './assets/images/android-icon-background.png',
      monochromeImage: './assets/images/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    intentFilters: [
      // Verified app links. `autoVerify` makes Android fetch
      // https://app.useveilapp.xyz/.well-known/assetlinks.json at install time; if the
      // fingerprint there does not match the installed build, links keep opening
      // in the browser rather than failing outright.
      {
        action: 'VIEW',
        autoVerify: true,
        category: ['BROWSABLE', 'DEFAULT'],
        data: ASSOCIATED_DOMAINS.flatMap((host) => [
          ...LINKED_PATHS.map((path) => ({ scheme: 'https', host, pathPrefix: `/${path}` })),
          ...LINKED_PAGES.map((page) => ({ scheme: 'https', host, path: `/${page}` })),
        ]),
      },
    ],
  },
  web: {
    // 'single' (SPA) not 'static': the wallet renders client-side (localStorage,
    // WebAuthn, secure storage) and has ~30 routes. Static output pre-renders
    // every route on the server, which OOMs Node (4 GB heap) pulling the full
    // stellar-sdk/WalletConnect graph per route. A client-rendered SPA is the
    // correct model here and avoids the server-render pass entirely.
    output: 'single',
    favicon: './assets/images/favicon.png',
  },
  plugins: [
    'expo-router',
    // react-native-passkeys is the single passkey library (issue #1043). On its
    // own it would drop the resolved androidx.credentials artifacts to
    // 1.3.0-alpha01; this local plugin pins them to 1.6.0 — the version every
    // build resolved to before the consolidation — so the Android provider
    // stack is unchanged. It also forces 1.6.0 onto the library's own compile
    // classpath: compiled against the alpha and run against 1.6.0, it could
    // not create a wallet (builds 20 to 27).
    './plugins/withAndroidCredentialsPin',
    // react-native-passkeys contains native code, so Expo Go cannot load it.
    // The dev client is what makes passkey registration testable on a device.
    'expo-dev-client',
    // Read-only Siri/App Intents for balance and price. Expo Go cannot load
    // these native intents; they are included in development and store builds.
    './plugins/withIosAppShortcuts',
    // Local plugin: static App Shortcuts for the read-only actions.
    ['./plugins/withAndroidShortcuts', { shortcuts: ANDROID_SHORTCUTS }],
    // Keeps the Android download small: R8, packed libraries, two processors.
    ['./plugins/withAndroidSmallApk', { forPeople: FOR_PEOPLE }],
    [
      'expo-contacts',
      {
        // Shown in the OS permission prompt on the airtime screen. It says what
        // we do with the list, because the honest answer is "nothing" — the
        // number you pick goes into the field you are already filling in, and
        // the contacts themselves are never copied, stored or sent anywhere.
        contactsPermission:
          'Veil can fill in a phone number from your contacts so you do not have to type it. Your contacts are not stored or sent anywhere.',
      },
    ],
    [
      'expo-splash-screen',
      {
        // One picture on every phone, light or dark: the gold mark on #0F0F0F.
        // It is drawn natively before any JavaScript runs, so it could only
        // ever follow the phone's setting and never the choice made inside
        // Veil. components/BrandSplash.tsx draws the same file at the same
        // size on the same colour and takes over from it.
        //
        // The mark fills 51.6% of the picture, so a width of 93 shows it
        // about 48 points wide. The picture is opaque on purpose: any
        // transparency is applied twice when the native files are made.
        //
        // Native: takes effect on the next build, not on a JS reload.
        backgroundColor: splash.background,
        image: './assets/images/splash-icon.png',
        imageWidth: splash.imageWidth,
      },
    ],
    'expo-secure-store',
    // SPP state storage uses SQLite with SQLCipher for encryption.
    // Database is encrypted at rest with a key held in the secure store.
    [
      'expo-sqlite',
      {
        useSQLCipher: true,
        // Not on Android yet: SQLCipher and the OpenSSL it brings are 4 MB of
        // the download, and no screen keeps private notes so far. The other
        // database, shared/lib/deviceStore.ts, holds no key. lib/privacy/storage.ts
        // refuses to open the notes in a build without SQLCipher; when a screen
        // starts to use it, delete this line.
        android: { useSQLCipher: false },
      },
    ],
    // Periodic background check for payments, so a notification can arrive
    // without the app being opened. Android runs it through WorkManager; the
    // plugin adds the iOS background-processing entitlement.
    'expo-background-task',
    [
      'expo-camera',
      {
        cameraPermission: 'Veil uses the camera to scan WalletConnect QR codes.',
      },
    ],
    [
      'expo-notifications',
      {
        // Use the Veil drape mark as the Android notification small icon.
        // The icon must be a white-on-transparent single-colour image — it is,
        // and Android tints it with `color` below.
        //
        // A dedicated crop rather than the adaptive-icon monochrome asset:
        // that one centres a 404px mark in a 1024px canvas, so only 39.5% of
        // each dimension is artwork. Android scales the whole canvas into a
        // 24dp frame, which left the drape rendering at roughly 9dp inside the
        // tinted circle — a speck. This asset is the identical glyph cropped
        // to 89% of its canvas, so it fills the frame.
        icon: './assets/images/notification-icon.png',
        color: '#FDDA24',
      },
    ],
    // The SPP native prover (Rust/uniffi, Android-first) needs no `plugins`
    // entry: expo-modules-autolinking scans the app's `modules/` directory and
    // wires the Gradle project itself (local Expo modules ship an
    // `expo-module.config.json`, not a config plugin). Listing a local module
    // path here makes `expo prebuild` evaluate the package root as a plugin,
    // which cannot work for a module whose JS entry re-exports TypeScript.
  ],
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
  extra: {
    eas: {
      projectId: '829ef278-f408-43ee-baf7-e0022a6e6736',
    },
  },
};

export default config;
