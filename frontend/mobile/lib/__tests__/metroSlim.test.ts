import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import * as RealOx from 'ox';

import * as EsToolkit from '../../shims/es-toolkit-compat';
import * as Ox from '../../shims/ox';
import { WalletConnectPay } from '../../shims/walletconnect-pay';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { STAND_INS, oneCopy, sameCopies } = require('../../metro.slim');

const ROOT = resolve(__dirname, '../..');
const MODULES = join(ROOT, 'node_modules');

/** What each installed copy of a file takes out of a package: `import{a as b,c}from"x"`. */
function namesTaken(from: string, file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:import|export)\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)]
    .filter(([, , source]) => source === from)
    .flatMap(([, names]) => names.split(',').map((name) => name.trim().split(/\s+as\s+/)[0]))
    .filter(Boolean);
}

/** The same file of a package, wherever npm put a copy of it. */
function copies(path: string): string[] {
  return [MODULES, ...['@reown/walletkit', '@walletconnect/pay', '@walletconnect/sign-client'].map((name) => join(MODULES, name, 'node_modules'))]
    .map((dir) => join(dir, path))
    .filter((file) => existsSync(file));
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '__tests__' || entry.name === 'node_modules') return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/**
 * metro.slim.js puts a small file where a large package was. If an update makes
 * somebody ask for a name that the small file does not have, the bundle is built
 * without a word and the call fails on the phone. These tests fail instead.
 */
describe('the small files in the place of large packages', () => {
  it('every one exists', () => {
    for (const file of Object.values<string>(STAND_INS)) expect(existsSync(join(ROOT, 'shims', file))).toBe(true);
  });

  it('ox: WalletConnect asks only for the parts that are there', () => {
    const files = copies('@walletconnect/utils/dist/index.js');
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const names = namesTaken('ox', file);
      expect(names.length).toBeGreaterThan(0);
      expect(Object.keys(Ox)).toEqual(expect.arrayContaining(names));
    }
  });

  it('ox: they are the same functions', () => {
    const payload = `0x${'11'.repeat(32)}` as const;
    const privateKey = `0x${'22'.repeat(32)}` as const;
    const signature = RealOx.Secp256k1.sign({ payload, privateKey });
    const hex = RealOx.Signature.toHex(signature);
    const signer = RealOx.Address.fromPublicKey(RealOx.Secp256k1.getPublicKey({ privateKey }));
    expect(Ox.Secp256k1.recoverAddress({ payload, signature: Ox.Signature.fromHex(hex) })).toBe(signer);
  });

  it('es-toolkit: WalletConnect asks only for isEqual', () => {
    const files = copies('@walletconnect/core/dist/index.js');
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(Object.keys(EsToolkit)).toEqual(expect.arrayContaining(namesTaken('es-toolkit/compat', file)));
    expect(EsToolkit.isEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(EsToolkit.isEqual({ a: 1 }, { a: 2 })).toBe(false);
  });

  it('WalletConnect Pay is not there, and WalletKit asks before it uses it', () => {
    expect(WalletConnectPay.isAvailable()).toBe(false);
    const kit = readFileSync(join(MODULES, '@reown/walletkit/dist/index.js'), 'utf8');
    const name = /import\{WalletConnectPay as (\w+)\}from"@walletconnect\/pay"/.exec(kit)?.[1];
    expect(name).toBeTruthy();
    expect(kit).toContain(`${name}.isAvailable()&&(`);
    expect(kit.split(`new ${name}(`)).toHaveLength(2);
  });

  it('Sentry for browsers finds everything it imports', () => {
    const dir = join(MODULES, '@sentry/browser/build/npm/esm');
    for (const [from, file] of Object.entries<string>(STAND_INS).filter(([name]) => name.startsWith('@sentry-internal/'))) {
      const shim = readFileSync(join(ROOT, 'shims', file), 'utf8');
      for (const user of ['index.js', 'feedbackSync.js', 'feedbackAsync.js']) {
        for (const name of namesTaken(from, join(dir, user))) expect(shim).toMatch(new RegExp(`export (?:const|function) ${name}\\b`));
      }
    }
  });

  it('no QR code of ours has an SVG file for a logo', () => {
    const users = ['app', 'components'].flatMap((dir) => sources(join(ROOT, dir))).filter((file) => /logoSVG|react-native-svg\/css/.test(readFileSync(file, 'utf8')));
    expect(users.map((file) => relative(ROOT, file))).toEqual([]);
  });
});

describe('one copy of the same version', () => {
  const instead: Map<string, string> = sameCopies(MODULES);
  const versionOf = (dir: string) => {
    const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return `${name}@${version}`;
  };

  it('only ever swaps a package for the same version of itself', () => {
    expect(instead.size).toBeGreaterThan(0);
    for (const [from, to] of instead) expect(versionOf(to)).toBe(versionOf(from));
  });

  it('never points at a copy that is itself replaced', () => {
    for (const to of instead.values()) expect(instead.has(to)).toBe(false);
  });

  it('rewrites a path inside a repeated package and leaves every other one', () => {
    const [from, to] = [...instead][0];
    const swap = oneCopy(MODULES);
    expect(swap(join(from, 'dist', 'index.js'))).toBe(join(to, 'dist', 'index.js'));
    expect(swap(join(to, 'index.js'))).toBe(join(to, 'index.js'));
    expect(swap(join(ROOT, 'app', '_layout.tsx'))).toBe(join(ROOT, 'app', '_layout.tsx'));
    expect(dirname(swap(join(MODULES, 'react', 'index.js')))).toBe(join(MODULES, 'react'));
  });
});
