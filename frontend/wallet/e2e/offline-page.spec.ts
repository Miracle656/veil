import vm from 'vm'

import { test, expect } from '@playwright/test'

// Only a production build has the service worker, and only CI serves one here (playwright.config.ts).
test.skip(!process.env.CI, 'needs a production build')

// Breaks: without a connection, a page that was not opened before is the browser's "This page couldn't load"
// instead of Veil's own offline page, because one of that page's files was not fetched beforehand.
test('the service worker fetches all the files of the offline page beforehand, and little else', async ({ request }) => {
  const worker = await (await request.get('/sw.js')).text()
  const kept = [...worker.matchAll(/url:"([^"]+)"/g)].map((found) => found[1])

  const page = await request.get('/offline')
  const asked = `${page.headers()['link']} ${(await page.text()).replace(/<script[^>]*\snoModule[^>]*>/gi, '')}`
  const files = [...new Set(asked.match(/\/_next\/static\/[^"'>\s\\]+/g))]

  expect(files.length).toBeGreaterThan(10)
  expect(files.filter((file) => !kept.includes(file))).toEqual([])
  expect(kept.length).toBeLessThan(60)
})

// Breaks: somebody whose line drops while the worker comes in gets a worker that does nothing, and keeps it until the
// next release. It has to fail as a whole: then the browser sets it up again the next time Home opens.
test('a service worker whose own scripts did not all arrive is not set up', async ({ request }) => {
  const worker = await (await request.get('/sw.js')).text()
  const scope: Record<string, unknown> = {
    URL,
    location: { href: 'https://app.useveilapp.xyz/sw.js' },
    registration: { scope: 'https://app.useveilapp.xyz/' },
    addEventListener: () => {},
    skipWaiting: () => {},
    importScripts: () => {
      throw new Error('the line dropped')
    },
  }
  scope.self = scope

  expect(() => vm.runInNewContext(worker, scope)).toThrow('the line dropped')
})
