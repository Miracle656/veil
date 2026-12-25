/**
 * shared/ is the website's own code (scripts/copy-shared.mjs). This makes the copy
 * again and compares. When it fails, the website has moved on: run
 *
 *   node scripts/copy-shared.mjs
 *
 * read the difference, and put right what the app's own files need to keep up.
 */
import { spawnSync } from 'child_process';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

const MOBILE = join(__dirname, '..', '..');
const WEBSITE_LIB = join(MOBILE, '..', 'wallet', 'lib');
const read = (...path: string[]) => readFileSync(join(...path), 'utf8');

const sourcesIn = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourcesIn(path);
    return name.endsWith('.ts') ? [path] : [];
  });

it('is what the website has now', () => {
  const { status, stderr } = spawnSync(process.execPath, [join(MOBILE, 'scripts', 'copy-shared.mjs'), '--check'], { encoding: 'utf8' });
  expect(stderr).toBe('');
  expect(status).toBe(0);
});

it('leaves nothing pointing at the website’s folders', () => {
  for (const path of sourcesIn(join(MOBILE, 'shared'))) expect(read(path)).not.toMatch(/from ['"]@\/|import\(['"]@\//);
});

it('says to the assistant what the server knows', () => {
  const website = read(WEBSITE_LIB, 'agentAssistant.ts');
  for (const words of [
    "export type Refusal = 'not-listed' | 'over-limit' | 'wrong-key' | 'no-key'",
    'export type BuyResult = BuyOutcome & { id: string }',
    'export type BuyCall = { id: string; shop: ShopName }',
    /export type BuyOutcome =\n(?: {2}\|.*\n)+/.exec(website)?.[0] ?? 'missing',
  ]) {
    expect(website).toContain(words);
    expect(read(MOBILE, 'shared', 'lib', 'agentAssistant.ts')).toContain(words);
  }
});

it('says why a call failed as the website does', () => {
  const ours = /export function describeFailure[\s\S]*?\n}\n/.exec(read(MOBILE, 'shared', 'lib', 'walletInvoke.ts'))?.[0];
  expect(ours).toBeDefined();
  expect(read(WEBSITE_LIB, 'walletInvoke.ts')).toContain(ours);
});
