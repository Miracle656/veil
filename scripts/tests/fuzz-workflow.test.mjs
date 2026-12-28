import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(repoRoot, path), 'utf8');

// Regression guards for #1127 and #1128. The old weekly workflow failed at
// `cargo install cargo-fuzz`, skipped both fuzz targets, and still opened
// "Fuzz panic" issues because the reporting steps only checked if: failure().
// A failed install must stay a broken CI report, never a fake crash.
describe('weekly fuzz workflow fuzzes both targets and reports honestly', () => {
  test('runs both fuzz targets on a schedule, including fuzz_webauthn', () => {
    const workflow = read('.github/workflows/fuzz.yml');
    assert.match(workflow, /cron: '0 3 \* \* 1'/);
    assert.match(workflow, /target: \[fuzz_check_auth, fuzz_webauthn\]/);
    assert.match(workflow, /cargo fuzz run "\$\{\{ matrix\.target \}\}"/);
  });

  test('each matrix target has a Cargo bin and fuzz target source file', () => {
    const workflow = read('.github/workflows/fuzz.yml');
    const matrix = workflow.match(/target: \[([^\]]+)\]/);
    assert.ok(matrix, 'expected a fuzz target matrix');
    const targets = matrix[1].split(',').map((target) => target.trim());
    const cargoToml = read('contracts/fuzz/Cargo.toml');

    for (const target of targets) {
      assert.match(cargoToml, new RegExp(`name = "${target}"`));
      assert.match(
        cargoToml,
        new RegExp(`path = "fuzz_targets/${target}\\.rs"`),
      );
      const sourcePath = `contracts/fuzz/fuzz_targets/${target}.rs`;
      assert.ok(existsSync(join(repoRoot, sourcePath)), `${sourcePath} is missing`);
      assert.match(read(sourcePath), /fuzz_target!\(/);
    }
    assert.ok(targets.includes('fuzz_webauthn'));
  });

  test('pins cargo-fuzz and the nightly toolchain and installs --locked', () => {
    const workflow = read('.github/workflows/fuzz.yml');
    assert.match(workflow, /CARGO_FUZZ_VERSION: \d+\.\d+\.\d+/);
    assert.match(workflow, /NIGHTLY_TOOLCHAIN: nightly-\d{4}-\d{2}-\d{2}/);
    assert.match(workflow, /rustup run "\$NIGHTLY_TOOLCHAIN" cargo --version/);
    assert.match(
      workflow,
      /rustup run "\$NIGHTLY_TOOLCHAIN" cargo install cargo-fuzz --version "\$CARGO_FUZZ_VERSION" --locked/,
    );
    assert.match(
      workflow,
      /rustup run "\$NIGHTLY_TOOLCHAIN" cargo fuzz run "\$\{\{ matrix\.target \}\}"/,
    );
  });

  test('classifies from crash artifacts before reporting and never fakes a panic', () => {
    const workflow = read('.github/workflows/fuzz.yml');
    assert.match(workflow, /continue-on-error: true/);
    assert.match(workflow, /if-no-files-found: error/);
    assert.match(
      workflow,
      /if \[ -n "\$crash_file" \]; then\s+verdict=crash\s+elif \[ "\$\{\{ steps\.fuzz\.outcome \}\}" != 'success' \]; then\s+#[^\n]*\n(?:[^\n]*\n)*?\s+verdict=broken/,
    );
    assert.match(
      workflow,
      /if: \$\{\{ always\(\) && steps\.classify\.outputs\.verdict == 'crash' \}\}/,
    );
    assert.match(
      workflow,
      /if: \$\{\{ always\(\) && steps\.classify\.outputs\.verdict == 'broken' \}\}/,
    );
    assert.match(workflow, /title: `Fuzz crash: \$\{target\} — \$\{process\.env\.RUN_DATE\}`/);
    assert.match(workflow, /## This is NOT a crash report/);
    assert.doesNotMatch(workflow, /Open issue on panic/);
  });
});
