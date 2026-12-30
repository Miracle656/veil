import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SDK = fileURLToPath(new URL('../../sdk/', import.meta.url))

const testFiles = readdirSync(join(SDK, 'src'), { recursive: true })
  .map(String)
  .filter((name) => /\.test\.tsx?$/.test(name))

test('SDK tests that pick their environment pick the one the mutation tests can read', () => {
  assert.ok(testFiles.length > 0, 'no SDK tests found')
  const other = testFiles.filter((name) => {
    const [, environment] = readFileSync(join(SDK, 'src', name), 'utf8').match(/@jest-environment\s+(\S+)/) ?? []
    return environment && !environment.startsWith('@stryker-mutator/jest-runner/jest-env/')
  })
  assert.deepEqual(other, [], 'use @stryker-mutator/jest-runner/jest-env/node (or /jsdom) in these files')
})
