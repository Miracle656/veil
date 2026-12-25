const { readFileSync } = require('node:fs');

const eas = require('../../eas.json');
const { DEVELOPMENT_ONLY, PHONES, appendOnce, leaveOut, optimise, setProperties } = require('../withAndroidSmallApk');

/**
 * The Android project is written at prebuild and nobody reads it afterwards, so
 * a mistake here is a large app, or an app without a feature, and no error.
 */
describe('withAndroidSmallApk', () => {
  it('replaces a property instead of writing it twice', () => {
    const before = [
      { type: 'comment', value: 'kept' },
      { type: 'property', key: 'expo.useLegacyPackaging', value: 'false' },
      { type: 'property', key: 'newArchEnabled', value: 'true' },
    ];
    const after = setProperties(before, { 'expo.useLegacyPackaging': 'true' });
    expect(after).toHaveLength(3);
    expect(after).toContainEqual({ type: 'property', key: 'expo.useLegacyPackaging', value: 'true' });
    expect(after).toContainEqual({ type: 'property', key: 'newArchEnabled', value: 'true' });
  });

  it('lets R8 optimise, and stops when React Native changes the line it edits', () => {
    const template = 'proguardFiles getDefaultProguardFile("proguard-android.txt"), "proguard-rules.pro"';
    const once = optimise(template);
    expect(once).toContain('proguard-android-optimize.txt');
    expect(optimise(once)).toBe(once);
    expect(() => optimise('android {}')).toThrow(/ProGuard/);
  });

  it('adds its block once, however often prebuild runs', () => {
    const once = appendOnce('android {}\n', '\n// veil:small-apk\n');
    expect(appendOnce(once, '\n// veil:small-apk\n')).toBe(once);
  });

  it('leaves the development launcher out for people, and puts it back for developers', () => {
    const own = { name: 'veil-mobile', scripts: { test: 'jest' } };
    const forPeople = leaveOut(own, DEVELOPMENT_ONLY);
    expect(forPeople.expo.autolinking.android.exclude).toEqual(DEVELOPMENT_ONLY);
    expect(leaveOut(forPeople, DEVELOPMENT_ONLY)).toEqual(forPeople);
    expect(leaveOut(forPeople, [])).toEqual(own);
  });

  it('touches nothing else that package.json says to Expo', () => {
    const own = { expo: { install: { exclude: ['x'] }, autolinking: { ios: { exclude: ['a'] }, android: { exclude: ['b'] } } } };
    const forPeople = leaveOut(own, DEVELOPMENT_ONLY);
    expect(forPeople.expo.install).toEqual({ exclude: ['x'] });
    expect(forPeople.expo.autolinking.ios).toEqual({ exclude: ['a'] });
    expect(forPeople.expo.autolinking.android.exclude).toEqual(['b', ...DEVELOPMENT_ONLY]);
    expect(leaveOut(forPeople, [])).toEqual(own);
  });
});

describe('the build that people get', () => {
  const pluginOf = (appEnv) => {
    const before = process.env.APP_ENV;
    if (appEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = appEnv;
    try {
      let config;
      jest.isolateModules(() => {
        config = require('../../app.config').default;
      });
      return config.plugins.find((plugin) => plugin[0] === './plugins/withAndroidSmallApk')[1];
    } finally {
      if (before === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = before;
    }
  };

  it.each(['community', 'production', 'preview'])('%s is for phones only', (profile) => {
    expect(pluginOf(eas.build[profile].env.APP_ENV)).toEqual({ forPeople: true });
  });

  it.each(['development', 'device'])('%s keeps the launcher and the emulators', (profile) => {
    expect(pluginOf(eas.build[profile].env.APP_ENV)).toEqual({ forPeople: false });
  });

  it('keeps both on a computer, where APP_ENV is not set', () => {
    expect(pluginOf(undefined)).toEqual({ forPeople: false });
  });

  it('runs on phones of 64 and of 32 bits', () => {
    expect(PHONES.split(',')).toEqual(['arm64-v8a', 'armeabi-v7a']);
  });
});

describe('what R8 must not remove', () => {
  const rules = readFileSync(require.resolve('../veil-proguard-rules.pro'), 'utf8');

  // Each of these is reached by name only. Losing one shows on the phone, not in the build.
  it.each([
    ['expo.modules.**', 'every Expo module, the passkey one included'],
    ['androidx.credentials.**', 'passkeys, and the check of the finished APK'],
    ['xyz.veil.wallet.**', 'the prover and the cover'],
    ['uniffi.**', 'the Rust prover'],
    ['com.sun.jna.**', 'the way to Rust'],
    ['com.swmansion.**', 'reanimated, worklets, gestures and screens'],
    ['com.reactnativekeyboardcontroller.**', 'the keyboard'],
    ['com.horcrux.svg.**', 'icons and QR codes'],
    ['com.reactnativecommunity.**', 'the web view, the network state and the storage'],
    ['com.google.mlkit.vision.barcode.**', 'the code reader'],
  ])('keeps %s: %s', (name) => {
    expect(rules).toContain(`-keep class ${name} { *; }`);
  });

  it('keeps the names, which JavaScript, Gson and stored notifications use', () => {
    expect(rules).toMatch(/^-dontobfuscate$/m);
  });
});
