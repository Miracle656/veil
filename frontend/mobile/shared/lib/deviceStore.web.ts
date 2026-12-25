/** The same for `expo start --web`, which is for looking at screens: the browser's own storage. */
const PREFIX = 'veil-shared:';

export const deviceStore = {
  get: (key: string): string | null => globalThis.localStorage.getItem(PREFIX + key),
  set: (key: string, value: string): void => globalThis.localStorage.setItem(PREFIX + key, value),
  remove: (key: string): void => globalThis.localStorage.removeItem(PREFIX + key),
  keys: (): string[] =>
    Object.keys(globalThis.localStorage).flatMap((key) => (key.startsWith(PREFIX) ? [key.slice(PREFIX.length)] : [])),
};
