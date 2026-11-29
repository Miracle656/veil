import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { name: packageName, version } = require('../package.json') as {
  name: string;
  version: string;
};

type DegitCall = { src: string; dest: string; opts: Record<string, unknown> };
const degitCalls: DegitCall[] = [];
let cloneError: Error | null = null;

const degitHandler = (src: string, opts: Record<string, unknown>) => ({
  clone: async (dest: string) => {
    degitCalls.push({ src, dest, opts });
    if (cloneError) {
      throw cloneError;
    }
  },
});

mock.module('degit', {
  defaultExport: degitHandler,
  namedExports: {
    default: degitHandler,
  },
});

const { scaffold } = await import('./index.js');

describe('create-veil-app', () => {
  let warnCalls: string[] = [];
  const originalWarn = console.warn;

  beforeEach(() => {
    degitCalls.length = 0;
    cloneError = null;
    warnCalls = [];
    delete process.env.VEIL_TEMPLATE_REF;
    delete process.env.VEIL_TEMPLATE_REPO;
    console.warn = (...args: unknown[]) => {
      warnCalls.push(args.map(String).join(' '));
    };
  });

  afterEach(() => {
    delete process.env.VEIL_TEMPLATE_REF;
    delete process.env.VEIL_TEMPLATE_REPO;
    console.warn = originalWarn;
  });

  test('default path uses the changesets tag ref derived from package name and version', async () => {
    delete process.env.VEIL_TEMPLATE_REF;
    const targetDir = path.join(os.tmpdir(), 'test-veil-default');

    await scaffold('next', targetDir, { skipInstall: true });

    assert.equal(degitCalls.length, 2);
    const expectedRef = `${packageName}@${version}`;
    assert.equal(degitCalls[0].src, `Miracle656/veil/examples/nextjs#${expectedRef}`);
    assert.equal(degitCalls[1].src, `Miracle656/veil/sdk#${expectedRef}`);
    assert(!degitCalls[0].src.endsWith('#main'));
    assert(!degitCalls[1].src.endsWith('#main'));
  });

  test('VEIL_TEMPLATE_REF override is used when set', async () => {
    process.env.VEIL_TEMPLATE_REF = 'my-custom-ref';
    const targetDir = path.join(os.tmpdir(), 'test-veil-override');

    await scaffold('next', targetDir, { skipInstall: true });

    assert.equal(degitCalls.length, 2);
    assert.equal(degitCalls[0].src, 'Miracle656/veil/examples/nextjs#my-custom-ref');
    assert.equal(degitCalls[1].src, 'Miracle656/veil/sdk#my-custom-ref');
    assert.equal(warnCalls.length, 1);
    assert(warnCalls[0].includes('my-custom-ref'));
  });

  test('missing tag (MISSING_REF code) produces a readable error regardless of degit wording', async () => {
    delete process.env.VEIL_TEMPLATE_REF;
    const targetDir = path.join(os.tmpdir(), 'test-veil-missing');
    const err = new Error('upstream ref lookup returned empty') as Error & { code?: string };
    err.code = 'MISSING_REF';
    cloneError = err;

    const expectedRef = `${packageName}@${version}`;
    await assert.rejects(
      async () => {
        await scaffold('next', targetDir, { skipInstall: true });
      },
      (thrown: Error) => {
        assert(thrown.message.includes('does not exist'));
        assert(thrown.message.includes(expectedRef));
        assert(!thrown.message.includes('upstream ref lookup returned empty'));
        assert.equal(thrown.cause, err);
        return true;
      }
    );
  });

  test('non-MISSING_REF degit errors are wrapped cleanly instead of leaking raw degit output', async () => {
    delete process.env.VEIL_TEMPLATE_REF;
    const targetDir = path.join(os.tmpdir(), 'test-veil-fetch-error');
    const err = new Error('could not fetch remote https://github.com/Miracle656/veil') as Error & { code?: string };
    err.code = 'COULD_NOT_FETCH';
    cloneError = err;

    const expectedRef = `${packageName}@${version}`;
    await assert.rejects(
      async () => {
        await scaffold('next', targetDir, { skipInstall: true });
      },
      (thrown: Error) => {
        assert(thrown.message.startsWith(`Failed to fetch template from Miracle656/veil#${expectedRef}:`));
        assert.equal(thrown.cause, err);
        return true;
      }
    );
  });

  test('VEIL_TEMPLATE_REPO override warns loudly and is used when set', async () => {
    process.env.VEIL_TEMPLATE_REPO = 'custom-org/veil-fork';
    const targetDir = path.join(os.tmpdir(), 'test-veil-repo-override');

    await scaffold('next', targetDir, { skipInstall: true });

    const expectedRef = `${packageName}@${version}`;
    assert.equal(degitCalls.length, 2);
    assert.equal(degitCalls[0].src, `custom-org/veil-fork/examples/nextjs#${expectedRef}`);
    assert.equal(degitCalls[1].src, `custom-org/veil-fork/sdk#${expectedRef}`);
    assert.equal(warnCalls.length, 1);
    assert(warnCalls[0].includes('custom-org/veil-fork'));
  });

  test('no override prints nothing', async () => {
    delete process.env.VEIL_TEMPLATE_REF;
    delete process.env.VEIL_TEMPLATE_REPO;
    const targetDir = path.join(os.tmpdir(), 'test-veil-no-warn');

    await scaffold('next', targetDir, { skipInstall: true });

    assert.equal(warnCalls.length, 0);
  });

  test('CLI still executes main() when NODE_ENV=test', () => {
    const cliPath = fileURLToPath(new URL('./index.ts', import.meta.url));
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', cliPath, '.'],
      {
        cwd: path.dirname(cliPath),
        env: { ...process.env, NODE_ENV: 'test' },
        encoding: 'utf8',
      }
    );

    assert.equal(result.status, 1);
    assert(result.stderr.includes('already exists and is not empty'));
  });
});
