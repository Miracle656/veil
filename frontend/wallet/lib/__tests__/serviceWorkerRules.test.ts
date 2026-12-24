/**
 * @jest-environment node
 */

/**
 * What the service worker may answer (pwa-caching.js), and what it throws away
 * when it takes over from an older one (public/forget-old-caches.js). next-pwa
 * is replaced by a stub that keeps the options it is given.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import vm from 'vm'

import { NETWORKS } from '../network'
import { NEW_WORKER_MARK } from '../oldWorker'

type Asked = { url: URL; sameOrigin: boolean; request: { mode: string } }
type Rule = { urlPattern: (asked: Asked) => boolean; handler: string; options?: Record<string, unknown> }

const mockGiven: { runtimeCaching: Rule[]; importScripts?: string[] } = { runtimeCaching: [] }
jest.mock('next-pwa', () => (options: typeof mockGiven) => {
  Object.assign(mockGiven, options)
  return (config: unknown) => config
})

const SITE = 'https://app.useveilapp.xyz'

/** Read from the file, because a rule gets into public/sw.js as text and must work there with nothing around it. */
const source = (file: string) => readFileSync(join(__dirname, '../..', file), 'utf8')
const file = { exports: [] as Rule[] }
vm.runInNewContext(source('pwa-caching.js'), { module: file })

/** The rule that decides a GET: the first that matches, as in Workbox. Without one the browser asks the network itself. */
function ruleFor(address: string, mode = 'cors'): Rule | undefined {
  const url = new URL(address, SITE)
  return file.exports.find(({ urlPattern }) =>
    vm.runInNewContext(`(${urlPattern})`)({ url, sameOrigin: url.origin === SITE, request: { mode } }),
  )
}

beforeAll(() => void jest.requireActual('../../next.config.js'))

describe("the service worker's rules", () => {
  // Breaks: next-pwa puts its own list back, which answers for every address there is.
  it('are the ones in pwa-caching.js, and no others', () => {
    expect(mockGiven.runtimeCaching).toBe(jest.requireActual('../../pwa-caching'))
  })

  // Breaks: money that has arrived is missing from Home for minutes, because an old answer is shown as if it were new.
  it.each([
    `${NETWORKS.testnet.horizonUrl}/accounts/GABC`,
    `${NETWORKS.testnet.horizonUrl}/accounts/GABC/payments?cursor=now`,
    `${NETWORKS.mainnet.horizonUrl}/accounts/GABC`,
    NETWORKS.testnet.rpcUrl,
    'https://lens-ldtu.onrender.com/price/XLM',
    'https://open.er-api.com/v6/latest/USD',
    'https://circle.com/.well-known/stellar.toml',
    'https://somebody.example/logo.png',
    'https://somebody.example/masquerade/07.json',
    '/api/rpc/mainnet',
    '/api/wraith/transfers/incoming/CABC?network=testnet',
    '/api/rates',
    // Whether Veil delivers: yesterday's answer would let a person burn USDC that Veil cannot deliver today.
    '/api/cctp/deliver?network=mainnet',
    '/dashboard?_rsc=1abc',
  ])('leave %s to the browser', (address) => {
    expect(ruleFor(address)).toBeUndefined()
  })

  it('leave an address of the API to the server, even when it is opened as a page', () => {
    expect(ruleFor('/api/rates', 'navigate')).toBeUndefined()
  })

  it('keep the pages for when there is no connection, and only for then', () => {
    const rule = ruleFor('/dashboard', 'navigate')
    expect(rule).toMatchObject({ handler: 'NetworkFirst', options: { cacheName: 'pages' } })
    // Breaks: a server that needs a while to answer is taken for no connection.
    expect(rule?.options).not.toHaveProperty('networkTimeoutSeconds')
  })

  it('keep the art of the Veil-ians, which never changes', () => {
    expect(ruleFor('/masquerade/07.jpg')).toMatchObject({ handler: 'CacheFirst', options: { cacheName: 'veil-ians' } })
  })

  it('have options, which next-pwa adds the offline page to and stops the build without', () => {
    for (const rule of file.exports) expect(rule.options).toBeDefined()
  })
})

// Breaks: somebody who was here before keeps the old answers of Horizon in their browser.
it('a new worker deletes what the older ones kept, and leaves its own files', async () => {
  expect(mockGiven.importScripts).toEqual(['/forget-old-caches.js'])
  const kept = new Set(['cross-origin', 'apis', 'others', 'static-data-assets', 'start-url', 'pages', 'veil-ians', 'workbox-precache-v2-https://app.useveilapp.xyz/'])
  const listeners: Record<string, (event: { waitUntil(work: Promise<unknown>): void }) => void> = {}
  vm.runInNewContext(source('public/forget-old-caches.js'), {
    self: { addEventListener: (name: string, listener: () => void) => { listeners[name] = listener } },
    caches: { keys: async () => [...kept], delete: async (name: string) => kept.delete(name), open: async (name: string) => kept.add(name) },
  })
  let work: Promise<unknown> | undefined
  listeners.activate({ waitUntil: (given) => { work = given } })
  await work
  expect([...kept]).toEqual(['veil-ians', 'workbox-precache-v2-https://app.useveilapp.xyz/', NEW_WORKER_MARK])
})
