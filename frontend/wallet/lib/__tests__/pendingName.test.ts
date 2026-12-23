/** #1079: the name kept across a trip to `/verify`. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { MAX_NAME_LENGTH } from '../names'
import { rememberPendingName, takePendingName } from '../pendingName'

beforeEach(() => window.sessionStorage.clear())

it('gives the name back once, then forgets it', () => {
  rememberPendingName('ada')
  expect(takePendingName()).toBe('ada')
  expect(takePendingName()).toBeNull()
})

it('gives back the normalised form', () => {
  rememberPendingName('  Ada ')
  expect(takePendingName()).toBe('ada')
})

it('drops anything that is not a valid name', () => {
  for (const bad of ['', 'ab', 'a'.repeat(MAX_NAME_LENGTH + 1), 'no spaces', '_ada']) {
    rememberPendingName(bad)
    expect(takePendingName()).toBeNull()
  }
})
