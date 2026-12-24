/**
 * @jest-environment node
 *
 * The script in <head> that lets go of the service worker Veil had until
 * December 2026 (lib/oldWorker.ts). It is run here as a page runs it.
 */
import vm from 'vm'

import { NEW_WORKER_MARK, OLD_WORKER_BOOT_SCRIPT } from '../oldWorker'

async function open({ controlled = true, online = true, kept = ['cross-origin', 'others', 'workbox-precache-v2-x'], lets = true } = {}) {
  const done: string[] = []
  const names = new Set(kept)
  const serviceWorker = {
    controller: controlled ? {} : null,
    getRegistration: async () => ({ unregister: async () => { done.push('off'); return lets } }),
  }
  const caches = { keys: async () => [...names], delete: async (name: string) => names.delete(name) }
  vm.runInNewContext(OLD_WORKER_BOOT_SCRIPT, {
    navigator: { serviceWorker, onLine: online }, caches, window: { caches }, location: { reload: () => done.push('load again') },
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  return { done, kept: [...names] }
}

// Breaks: somebody who used Veil before goes on seeing old balances for minutes after the fix is live.
it('takes the old worker off, deletes the answers it kept, and loads once more', async () => {
  expect(await open()).toEqual({ done: ['off', 'load again'], kept: ['workbox-precache-v2-x'] })
})

// Breaks: the page loads again and again, or a person without a connection loses the page they had.
it.each([
  ['the new worker is in charge', { kept: ['pages', 'start-url', 'workbox-precache-v2-x', NEW_WORKER_MARK] }],
  ['no worker is in charge', { controlled: false }],
  ['there is no connection', { online: false }],
])('does nothing when %s', async (_when, page) => {
  expect((await open(page)).done).toEqual([])
})

// Breaks: the new worker is taken off, and the page loads twice, because of what the old one wrote on its way out.
it('only deletes what the old worker kept once the new one is in charge', async () => {
  expect(await open({ kept: ['cross-origin', 'pages', NEW_WORKER_MARK] })).toEqual({ done: [], kept: ['pages', NEW_WORKER_MARK] })
})

it('does not load again when the old worker cannot be taken off', async () => {
  expect((await open({ lets: false })).done).toEqual(['off'])
})

it('goes past a browser without workers', () => {
  expect(() => vm.runInNewContext(OLD_WORKER_BOOT_SCRIPT, { navigator: {}, window: {} })).not.toThrow()
})
