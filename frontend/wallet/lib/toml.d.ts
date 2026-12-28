/** `toml` (BurntSushi/toml 0.4 parser) ships no types; only `parse` is used. */
declare module 'toml' {
  export function parse(input: string): Record<string, unknown>
}
