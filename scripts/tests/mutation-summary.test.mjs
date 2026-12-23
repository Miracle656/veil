import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(repoRoot, path), 'utf8');
const require = createRequire(import.meta.url);
const { summarizeMutants } = require('../mutation-summary.cjs');

const mutants = (...statuses) => statuses.map((status, id) => ({ id: String(id), status }));

// Regression guard for #1719. The comment step read `entry.totals`, a field
// the Stryker report does not have, so every count fell back to 0 and the
// comment always said: score n/a%, killed 0, survived 0, total 0.
describe('summarizeMutants counts the statuses of a mutants list', () => {
  test('3 Killed, 1 Timeout and 1 Survived give 80.0%', () => {
    const list = mutants('Killed', 'Killed', 'Killed', 'Timeout', 'Survived');
    assert.deepEqual(summarizeMutants(list), {
      score: '80.0%',
      killed: 4,
      survived: 1,
      noCoverage: 0,
      total: 5,
    });
  });

  test('an empty list gives n/a and zeros', () => {
    assert.deepEqual(summarizeMutants([]), {
      score: 'n/a',
      killed: 0,
      survived: 0,
      noCoverage: 0,
      total: 0,
    });
  });

  test('a missing list is read as an empty one', () => {
    for (const missing of [undefined, null, 'Killed', {}]) {
      assert.equal(summarizeMutants(missing).score, 'n/a');
      assert.equal(summarizeMutants(missing).total, 0);
    }
  });

  test('an Ignored mutant changes nothing', () => {
    const without = mutants('Killed', 'Killed', 'Killed', 'Timeout', 'Survived');
    const withIgnored = [...without, { id: 'x', status: 'Ignored' }, { id: 'y', status: 'Ignored' }];
    assert.deepEqual(summarizeMutants(withIgnored), summarizeMutants(without));
  });

  test('the other statuses that are left out change nothing either', () => {
    const base = mutants('Killed', 'Survived');
    for (const status of ['CompileError', 'RuntimeError', 'Pending', 'SomethingNew', undefined]) {
      assert.deepEqual(summarizeMutants([...base, { status }, null]), summarizeMutants(base));
    }
  });

  test('NoCoverage is in the total and lowers the score, but is not survived', () => {
    const summary = summarizeMutants(mutants('Killed', 'NoCoverage', 'NoCoverage', 'Survived'));
    assert.deepEqual(summary, { score: '25.0%', killed: 1, survived: 1, noCoverage: 2, total: 4 });
  });

  test('Timeout counts as killed', () => {
    assert.deepEqual(summarizeMutants(mutants('Timeout', 'Timeout')), {
      score: '100.0%',
      killed: 2,
      survived: 0,
      noCoverage: 0,
      total: 2,
    });
  });

  test('the score has one decimal and never the text n/a%', () => {
    assert.equal(summarizeMutants(mutants('Killed', 'Survived', 'Survived')).score, '33.3%');
    assert.equal(summarizeMutants(mutants('Killed', 'Killed', 'Survived')).score, '66.7%');
    assert.equal(summarizeMutants(mutants('Survived')).score, '0.0%');
    assert.equal(summarizeMutants(mutants('Ignored')).score, 'n/a');
  });

  test('a list only of statuses that are left out gives n/a, not 0.0%', () => {
    assert.equal(summarizeMutants(mutants('Ignored', 'CompileError')).score, 'n/a');
  });
});

describe('the mutation workflow uses the function', () => {
  const workflow = read('.github/workflows/mutation.yml');

  test('it loads the script from the root of the repository', () => {
    assert.match(workflow, /require\('\.\/scripts\/mutation-summary\.cjs'\)/);
    assert.match(workflow, /summarizeMutants\(entry\.mutants\)/);
  });

  test('it no longer reads totals', () => {
    assert.doesNotMatch(workflow, /totals/);
  });

  test('the comment cannot show n/a%: the score already has its sign', () => {
    assert.doesNotMatch(workflow, /\$\{score\}%/);
    assert.match(workflow, /\| Mutation score \| \*\*\$\{score\}\*\* \|/);
  });

  test('the comment still shows killed, survived and total', () => {
    assert.match(workflow, /\| Killed \| \$\{killed\} \|/);
    assert.match(workflow, /\| Survived \| \$\{survived\} \|/);
    assert.match(workflow, /\| Total mutants \| \$\{total\} \|/);
  });
});

describe('the comment step, run as the workflow runs it', () => {
  // Take the script out of the workflow and run it against a small report, with
  // stand-ins for what actions/github-script provides.
  const workflow = read('.github/workflows/mutation.yml');
  const start = workflow.indexOf('script: |');
  const lines = workflow.slice(start).split(/\r?\n/).slice(1);
  const body = [];
  for (const line of lines) {
    if (line.trim() !== '' && !line.startsWith('            ')) break;
    body.push(line.slice(12));
  }
  const source = body.join('\n').replace("'${{ inputs.pr_number }}'", "'42'");

  async function runStep(report) {
    const comments = [];
    const fakeFs = {
      existsSync: () => report !== null,
      readFileSync: () => JSON.stringify(report),
    };
    const fakeRequire = (name) => (name === 'fs' ? fakeFs : require(join(repoRoot, name)));
    const github = { rest: { issues: { createComment: async (comment) => comments.push(comment) } } };
    const context = { repo: { owner: 'o', repo: 'r' } };
    const core = { warning: () => {} };
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction('require', 'github', 'context', 'core', source)(fakeRequire, github, context, core);
    return comments;
  }

  test('posts the real counts of src/utils.ts', async () => {
    const comments = await runStep({
      files: {
        'src/other.ts': { mutants: mutants('Survived') },
        'src/utils.ts': { mutants: mutants('Killed', 'Killed', 'Killed', 'Timeout', 'Survived', 'Ignored') },
      },
    });

    assert.equal(comments.length, 1);
    assert.equal(comments[0].issue_number, 42);
    assert.match(comments[0].body, /\| Mutation score \| \*\*80\.0%\*\* \|/);
    assert.match(comments[0].body, /\| Killed \| 4 \|/);
    assert.match(comments[0].body, /\| Survived \| 1 \|/);
    assert.match(comments[0].body, /\| Total mutants \| 5 \|/);
  });

  test('says n/a, without a percent sign, for a file with no mutants', async () => {
    const comments = await runStep({ files: { 'src/utils.ts': { mutants: [] } } });

    assert.match(comments[0].body, /\| Mutation score \| \*\*n\/a\*\* \|/);
    assert.doesNotMatch(comments[0].body, /n\/a%/);
  });

  test('posts nothing when there is no report', async () => {
    assert.deepEqual(await runStep(null), []);
  });
});
