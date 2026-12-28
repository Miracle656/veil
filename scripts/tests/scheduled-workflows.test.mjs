import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(repoRoot, path), 'utf8');

// Regression guards for the scheduled-workflow failures in #1118, #1122 and
// #1127. All three were the check breaking, not the code under test: an
// unpinned dependency install changed underneath a nightly/weekly job, and
// the failure was then reported as if the product had failed.
describe('scheduled workflows stay pinned and honest', () => {
  test('testnet smoke installs stellar-sdk from the lockfile, never unpinned', () => {
    const smoke = read('.github/workflows/testnet-smoke.yml');
    assert.match(smoke, /run: npm ci/);
    assert.doesNotMatch(smoke, /run: npm install @stellar\/stellar-sdk/);
    // SDK v17+ Horizon client namespace (the original #1118/#1122 crash).
    assert.match(smoke, /new Horizon\.Server\(/);
    assert.doesNotMatch(smoke, /new Server\(/);
  });

  test('fuzz workflow pins cargo-fuzz and the nightly, installed --locked', () => {
    const fuzz = read('.github/workflows/fuzz.yml');
    assert.match(fuzz, /CARGO_FUZZ_VERSION: \d+\.\d+\.\d+/);
    assert.match(fuzz, /NIGHTLY_TOOLCHAIN: nightly-\d{4}-\d{2}-\d{2}/);
    assert.match(fuzz, /cargo install cargo-fuzz --version "\$\{?CARGO_FUZZ_VERSION\}?" --locked/);
  });

  test('fuzz workflow only reports a crash with crash-artifact evidence', () => {
    const fuzz = read('.github/workflows/fuzz.yml');
    // Outcome is classified from artifacts before any issue is opened, so a
    // broken toolchain install can never again be filed as a fuzz panic
    // (#1127, root-caused in #1051).
    assert.match(fuzz, /verdict=crash/);
    assert.match(fuzz, /verdict=broken/);
    assert.match(fuzz, /steps\.classify\.outputs\.verdict == 'crash'/);
    assert.doesNotMatch(fuzz, /title: 'fuzz panic'/);
  });
});
