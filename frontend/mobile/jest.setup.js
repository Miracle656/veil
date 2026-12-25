/**
 * Per-test-file setup, appended to the `jest-expo` preset's own setup files.
 *
 * `@react-native-async-storage/async-storage` is a native module: under Jest
 * there is no native runtime, so it resolves to `null` and every file that
 * imports it — directly or transitively — throws at import time, before a
 * single test runs. The package ships an official in-memory mock for exactly
 * this; registering it here is what lets those suites execute at all.
 */
jest.mock('@react-native-async-storage/async-storage', () => {
  try {
    return require('@react-native-async-storage/async-storage/jest');
  } catch {
    try {
      return require('@react-native-async-storage/async-storage/jest/async-storage-mock');
    } catch {
      return require('@react-native-async-storage/async-storage/lib/module/jest/AsyncStorageMock.js');
    }
  }
});

/**
 * `expo-sqlite/kv-store` opens a real database on the phone. The shared code keeps
 * its notes there (shared/lib/deviceStore.ts); here they are in memory, one store
 * for each name, and gone with the test file.
 */
jest.mock('expo-sqlite/kv-store', () => {
  class SQLiteStorage {
    constructor() {
      this.kept = new Map();
    }
    getItemSync(key) {
      return this.kept.get(key) ?? null;
    }
    setItemSync(key, value) {
      this.kept.set(key, String(value));
    }
    removeItemSync(key) {
      return this.kept.delete(key);
    }
    getAllKeysSync() {
      return [...this.kept.keys()];
    }
    clearSync() {
      this.kept.clear();
      return true;
    }
  }
  return { SQLiteStorage, default: new SQLiteStorage() };
});

/** Native as well. The package brings its own stand-in: a keyboard that never opens. */
jest.mock('react-native-keyboard-controller', () => require('react-native-keyboard-controller/jest'));
