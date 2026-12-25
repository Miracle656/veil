/**
 * The app shows only what works.
 *
 * No list, menu or grid names a service that cannot be used, nothing leads to a
 * screen that is not in Veil, and no screen says "coming soon". These read the
 * source, so a new screen is held to it as well.
 */
import fs from 'fs';
import path from 'path';

import ts from 'typescript';

import { ASSISTANT_SCREEN_ROUTES } from '../lib/assistantScreens';
import { NOT_IN_APP } from '../lib/notInApp';
import { SERVICES } from '../lib/services';

const ROOT = path.join(__dirname, '..');

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(rel);
    return /\.tsx?$/.test(entry.name) ? [rel] : [];
  });
}

/** Every piece of text in a file that is not a comment, with its line. */
function strings(file: string): { text: string; line: number }[] {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(path.join(ROOT, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: { text: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      found.push({
        text: node.text.replace(/\s+/g, ' ').trim(),
        line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const shipped = [...sources('app'), ...sources('components'), ...sources('hooks'), ...sources('lib')];

/**
 * Screens that stay in the repository without a way in. They may name each
 * other's paths, and /verify returns to the one that sent the person there.
 */
const UNLINKED = [
  'app/data.tsx',
  'app/electricity.tsx',
  'app/power.tsx',
  'app/cabletv.tsx',
  'app/betting.tsx',
  ...sources('app/privacy'),
];

it('says "coming soon" nowhere, in none of its forms', () => {
  const soon = /coming soon|^soon$|not yet available|not available yet|being built|not planned|under construction|stay tuned/i;
  const said = shipped.flatMap((file) =>
    strings(file)
      .filter(({ text }) => soon.test(text))
      .map(({ text, line }) => `${file}:${line} ${text}`),
  );
  expect(said).toEqual([]);
});

it('leads from no screen to one that is not in the app', () => {
  const gone = new Set(Object.keys(NOT_IN_APP));
  const links = shipped
    .filter((file) => !UNLINKED.includes(file) && file !== 'lib/notInApp.ts' && file !== 'app/verify.tsx')
    .flatMap((file) =>
      strings(file)
        .filter(({ text }) => gone.has(text.split('?')[0]))
        .map(({ text, line }) => `${file}:${line} ${text}`),
    );
  expect(links).toEqual([]);
});

it('offers three services in naira, and none that cannot be paid', () => {
  // That each opens a screen that is there: lib/__tests__/services.test.ts.
  expect(SERVICES.filter((s) => s.naira).map((s) => s.id)).toEqual(['airtime', 'buy', 'cash-out']);
});

it('sends nobody from the assistant to a screen that is not in the app', () => {
  for (const route of Object.values(ASSISTANT_SCREEN_ROUTES)) {
    if (route) expect(NOT_IN_APP[route]).toBeUndefined();
  }
});

it('holds no page with invented pools, no vault that only pretends', () => {
  for (const file of ['app/pools.tsx', 'app/vault.tsx', 'lib/vault.ts', 'components/ServicesDrawer.tsx']) {
    expect(fs.existsSync(path.join(ROOT, file))).toBe(false);
  }
});

it('leads nobody to the comparison of provers, which only opens while developing', () => {
  const settings = fs.readFileSync(path.join(ROOT, 'app/settings/index.tsx'), 'utf8');
  expect(settings).not.toContain('/prover-spike');
});
