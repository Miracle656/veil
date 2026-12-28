'use strict';

/**
 * Counts for the mutation test comment on a pull request
 * (.github/workflows/mutation.yml).
 *
 * Stryker's report has, for each file, a list called `mutants`. Each item has a
 * `status`. The workflow used to read `totals.killed` and `totals.survived`,
 * and the report has no field `totals`, so the comment always said 0.
 *
 * - `Killed` and `Timeout` count as killed: a test noticed the change.
 * - The total is killed plus `Survived` plus `NoCoverage`.
 * - Every other status (`Ignored`, `CompileError`, `RuntimeError`, `Pending`)
 *   is left out: such a mutant was never a fair test of the tests.
 */

const KILLED_STATUSES = new Set(['Killed', 'Timeout']);

/**
 * @param {ReadonlyArray<{ status?: string }> | null | undefined} mutants
 *   the `mutants` list of one file of the report
 * @returns {{ score: string, killed: number, survived: number, noCoverage: number, total: number }}
 *   `score` is text: `80.0%`, or `n/a` when the total is 0
 */
function summarizeMutants(mutants) {
  let killed = 0;
  let survived = 0;
  let noCoverage = 0;

  for (const mutant of Array.isArray(mutants) ? mutants : []) {
    const status = mutant && mutant.status;
    if (KILLED_STATUSES.has(status)) killed += 1;
    else if (status === 'Survived') survived += 1;
    else if (status === 'NoCoverage') noCoverage += 1;
  }

  const total = killed + survived + noCoverage;
  const score = total > 0 ? `${((killed / total) * 100).toFixed(1)}%` : 'n/a';
  return { score, killed, survived, noCoverage, total };
}

module.exports = { summarizeMutants };
