/**
 * What stays out of the JavaScript bundle, and why it is safe.
 *
 * People get the app as a file to download, many of them on paid mobile data, so
 * the bundle carries only what the app can reach. Two rules, both used by
 * `metro.config.js` for Android and iOS (the web build is left alone):
 *
 *   1. STAND_INS: a package is pulled in whole for one small thing, or for a
 *      feature Veil does not have. Metro does not drop unused exports, so the
 *      small thing is taken by name from a file in `shims/`, and the rest never
 *      enters the bundle. `lib/__tests__/metroSlim.test.ts` reads the installed
 *      packages and fails when one of them starts to ask for more.
 *   2. oneCopy: npm installs the same version of a package several times (three
 *      times @walletconnect/utils 2.25.0, for example). The code is the same to
 *      the byte, so all of them are read from one folder.
 */
const fs = require('fs');
const path = require('path');

/** Exact module name -> file in `shims/`. */
const STAND_INS = {
  // WalletConnect Pay: card-like payments through WalletConnect's own service,
  // which Veil does not offer. 290 KB, most of it a WebAssembly file. Its native
  // half is left out by plugins/withAndroidSmallApk.js, so this must stay too.
  '@walletconnect/pay': 'walletconnect-pay.js',
  // An Ethereum library; WalletConnect uses two parts of it to check a signature.
  // Whole, it brings word lists in ten languages and a name table.
  ox: 'ox.js',
  // 411 files for one comparison.
  'es-toolkit/compat': 'es-toolkit-compat.js',
  // A CSS parser, only for a logo drawn from an SVG file inside a QR code.
  'react-native-svg/css': 'react-native-svg-css.js',
  // Recording of web pages and a feedback form for browsers. Neither runs in an app.
  '@sentry-internal/replay': 'sentry-replay.js',
  '@sentry-internal/replay-canvas': 'sentry-replay.js',
  '@sentry-internal/feedback': 'sentry-feedback.js',
};

function manifest(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** The packages directly inside one `node_modules`. */
function packagesIn(nodeModules) {
  let names;
  try {
    names = fs.readdirSync(nodeModules);
  } catch {
    return [];
  }
  return names
    .filter((name) => !name.startsWith('.'))
    .flatMap((name) => (name.startsWith('@') ? fs.readdirSync(path.join(nodeModules, name)).map((n) => `${name}/${n}`) : [name]))
    .map((name) => path.join(nodeModules, name));
}

/** Every package folder below `root`, nested ones included. Links are not followed. */
function allPackages(root) {
  return packagesIn(root).flatMap((dir) => {
    const nested = path.join(dir, 'node_modules');
    return [dir, ...(fs.existsSync(nested) && !fs.lstatSync(dir).isSymbolicLink() ? allPackages(nested) : [])];
  });
}

/**
 * Folder -> folder to read instead, for copies that are the same version AND
 * whose own dependencies are the same versions all the way down. A copy with
 * one different dependency keeps its folder.
 */
function sameCopies(root) {
  const stop = path.dirname(root);
  const find = (from, name) => {
    for (let dir = from; dir.startsWith(stop); dir = path.dirname(dir)) {
      if (path.basename(dir) === 'node_modules') continue;
      const candidate = path.join(dir, 'node_modules', name);
      if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    }
    return null;
  };
  const seen = new Map();
  const print = (dir, above = []) => {
    if (seen.has(dir)) return seen.get(dir);
    const pkg = manifest(dir);
    if (!pkg) return `?${dir}`;
    const id = `${pkg.name}@${pkg.version}`;
    // A circle of packages: the names are enough, they are printed further up.
    if (above.includes(dir)) return id;
    const needs = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies };
    const text = `${id}(${Object.keys(needs)
      .sort()
      .map((name) => {
        const at = find(dir, name);
        return at ? print(at, [...above, dir]) : `-${name}`;
      })
      .join()})`;
    if (!above.length) seen.set(dir, text);
    return text;
  };

  const byName = new Map();
  for (const dir of allPackages(root)) {
    const pkg = manifest(dir);
    if (!pkg?.name || !pkg.version) continue;
    const id = `${pkg.name}@${pkg.version}`;
    byName.set(id, [...(byName.get(id) ?? []), dir]);
  }
  const instead = new Map();
  for (const dirs of byName.values()) {
    if (dirs.length < 2) continue;
    dirs.sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const first = new Map();
    for (const dir of dirs) {
      const text = print(dir);
      if (first.has(text)) instead.set(dir, first.get(text));
      else first.set(text, dir);
    }
  }
  return instead;
}

/** Wraps a file path: a file in a repeated package folder is read from the first one. */
function oneCopy(root) {
  let instead;
  return (filePath) => {
    const at = filePath.lastIndexOf(`${path.sep}node_modules${path.sep}`);
    if (at < 0) return filePath;
    instead ??= sameCopies(root);
    const rest = filePath.slice(at + 14).split(path.sep);
    const name = rest.slice(0, rest[0].startsWith('@') ? 2 : 1);
    const dir = path.join(filePath.slice(0, at), 'node_modules', ...name);
    const other = instead.get(dir);
    return other ? path.join(other, ...rest.slice(name.length)) : filePath;
  };
}

module.exports = { STAND_INS, sameCopies, oneCopy };
