/**
 * Where the shared code keeps its notes on this phone: deposit addresses, what
 * came in, moves that are not finished, payments that are not confirmed.
 *
 * SQLite, and not AsyncStorage: the shared code writes a payment down just before
 * it is sent, and needs it to be on the disk when the call returns. It holds no
 * key and no secret; those stay in the secure store (lib/storage.ts).
 */
import { SQLiteStorage } from 'expo-sqlite/kv-store';

const store = new SQLiteStorage('veil-shared');

export const deviceStore = {
  get: (key: string): string | null => store.getItemSync(key),
  set: (key: string, value: string): void => store.setItemSync(key, value),
  remove: (key: string): void => void store.removeItemSync(key),
  keys: (): string[] => store.getAllKeysSync(),
};
