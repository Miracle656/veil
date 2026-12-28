/**
 * Error reports, for somebody who has switched them on, with the real Sentry
 * client and nothing sent: what was pressed on the way to an error is written on
 * the screen, and a screen has names that only the owner should see.
 */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

const sent: string[] = []
jest.mock('@sentry/nextjs', () => {
  const real = jest.requireActual('@sentry/browser')
  return {
    ...real,
    init: (options: object) =>
      real.init({
        ...options,
        dsn: `https://${'0'.repeat(32)}@example.invalid/1`,
        transport: () => ({ send: async (envelope: unknown) => (sent.push(JSON.stringify(envelope)), {}), flush: async () => true }),
      }),
  }
})

import * as Sentry from '@sentry/nextjs'

import { initSentry, setSentryOptIn } from '../sentry'

it('do not carry the words of what was pressed', async () => {
  setSentryOptIn(true)
  initSentry()
  document.body.innerHTML = '<button aria-label="Ada Lovelace, who owes me" title="Ada Lovelace">x</button>'
  document.querySelector('button')!.click()
  Sentry.captureException(new Error('something else'))
  await Sentry.flush(1_000)
  expect(sent.join()).toContain('something else')
  expect(sent.join()).not.toContain('Ada Lovelace')
})
