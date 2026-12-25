/**
 * Expo config plugin: a small Android app for people who download it.
 *
 * Veil is given out as one APK from GitHub, not from a store that would send each
 * phone only its own part. Every line below takes something out that no phone
 * needs; `scripts/apk-size.mjs` fails a build that is too large.
 *
 * For every release build:
 *   - R8 and resource shrinking, with the rules in veil-proguard-rules.pro.
 *   - Native libraries packed inside the APK. Android unpacks them once while
 *     installing, so starting the app costs nothing extra, but it needs the
 *     unpacked size once more on the phone.
 *   - No second WebP decoder (every Android that can install Veil has one).
 *   - No WalletConnect Pay library; metro.slim.js leaves out its JavaScript half.
 *
 * Only for a build that is given to people (`forPeople`, see app.config.ts):
 *   - arm64-v8a and armeabi-v7a, the two kinds of processor phones have. x86 is
 *     for emulators on Intel machines and stays in development and test builds.
 *   - Expo's development launcher and menu, with the Compose and GraphQL
 *     libraries they bring, are left out.
 */
const fs = require('fs');
const path = require('path');
const { withAppBuildGradle, withDangerousMod, withGradleProperties } = require('expo/config-plugins');

const PHONES = 'arm64-v8a,armeabi-v7a';
const PHONES_AND_EMULATORS = `${PHONES},x86,x86_64`;

const PROPERTIES = {
  'android.enableMinifyInReleaseBuilds': 'true',
  'android.enableShrinkResourcesInReleaseBuilds': 'true',
  'expo.useLegacyPackaging': 'true',
  'expo.webp.enabled': 'false',
};

const DEVELOPMENT_ONLY = ['expo-dev-client', 'expo-dev-launcher', 'expo-dev-menu', 'expo-dev-menu-interface'];

const MARKER = 'veil:small-apk';

const APP_GRADLE = `
// ${MARKER}
android {
    defaultConfig {
        // The app speaks English. Android's own libraries bring every sentence in
        // eighty languages, and none of them is shown next to our words.
        resourceConfigurations += ['en']
    }
    packagingOptions {
        jniLibs {
            // WalletConnect Pay. Nothing asks for it: metro.slim.js says it is not there.
            excludes += ['**/libuniffi_yttrium_wcpay.so']
        }
    }
}
`;

function setProperties(properties, values) {
  const others = properties.filter((item) => item.type !== 'property' || !(item.key in values));
  return [...others, ...Object.entries(values).map(([key, value]) => ({ type: 'property', key, value }))];
}

/**
 * React Native's template asks for the rules file that forbids R8 to optimise,
 * which leaves 2 MB on the table. Android's own advice is the other one.
 */
function optimise(contents) {
  const plain = 'getDefaultProguardFile("proguard-android.txt")';
  const better = 'getDefaultProguardFile("proguard-android-optimize.txt")';
  if (contents.includes(better)) return contents;
  if (!contents.includes(plain)) {
    throw new Error('withAndroidSmallApk: android/app/build.gradle names no default ProGuard file.');
  }
  return contents.replace(plain, better);
}

/** Adds `block` once, at the end. */
function appendOnce(contents, block) {
  return contents.includes(MARKER) ? contents : `${contents.trimEnd()}\n${block}`;
}

/**
 * Sets or clears what is left out of the native build in package.json. That file
 * is the only place Expo's autolinking reads a list from: the setting of the same
 * name in settings.gradle joins the names into one that never matches (SDK 54).
 */
function leaveOut(packageJson, names) {
  const { autolinking = {}, ...expo } = packageJson.expo ?? {};
  const { android = {}, ...platforms } = autolinking;
  const { exclude = [], ...rest } = android;
  const list = [...exclude.filter((name) => !DEVELOPMENT_ONLY.includes(name)), ...names];
  const tidy = (object) => (Object.keys(object).length ? object : undefined);
  const nextAndroid = tidy({ ...rest, ...(list.length ? { exclude: list } : {}) });
  const nextLinking = tidy({ ...platforms, ...(nextAndroid ? { android: nextAndroid } : {}) });
  const nextExpo = tidy({ ...expo, ...(nextLinking ? { autolinking: nextLinking } : {}) });
  const { expo: _expo, ...others } = packageJson;
  return nextExpo ? { ...others, expo: nextExpo } : others;
}

module.exports = function withAndroidSmallApk(config, { forPeople = false } = {}) {
  config = withGradleProperties(config, (cfg) => {
    cfg.modResults = setProperties(cfg.modResults, {
      ...PROPERTIES,
      reactNativeArchitectures: forPeople ? PHONES : PHONES_AND_EMULATORS,
    });
    return cfg;
  });

  config = withAppBuildGradle(config, (cfg) => {
    cfg.modResults.contents = appendOnce(optimise(cfg.modResults.contents), APP_GRADLE);
    return cfg;
  });

  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const { projectRoot, platformProjectRoot } = cfg.modRequest;
      const target = path.join(platformProjectRoot, 'app', 'proguard-rules.pro');
      const rules = fs.readFileSync(require.resolve('./veil-proguard-rules.pro'), 'utf8');
      const now = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
      fs.writeFileSync(target, appendOnce(now, `\n# ${MARKER}\n${rules}`));

      const manifest = path.join(projectRoot, 'package.json');
      const before = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      const after = leaveOut(before, forPeople ? DEVELOPMENT_ONLY : []);
      if (JSON.stringify(after) !== JSON.stringify(before)) {
        fs.writeFileSync(manifest, `${JSON.stringify(after, null, 2)}\n`);
      }
      return cfg;
    },
  ]);
};

module.exports.setProperties = setProperties;
module.exports.optimise = optimise;
module.exports.appendOnce = appendOnce;
module.exports.leaveOut = leaveOut;
module.exports.DEVELOPMENT_ONLY = DEVELOPMENT_ONLY;
module.exports.PHONES = PHONES;
