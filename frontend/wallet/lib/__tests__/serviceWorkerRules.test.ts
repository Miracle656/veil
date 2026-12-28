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

type Entry = { url: string; revision: string | null | undefined }

const mockGiven: {
  runtimeCaching: Rule[]
  importScripts?: string[]
  additionalManifestEntries?: Entry[]
  chunks?: string[]
  buildExcludes?: RegExp[]
  manifestTransforms?: ((entries: Entry[]) => { manifest: Entry[] })[]
} = { runtimeCaching: [] }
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

const config = jest.requireActual('../../next.config.js')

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

  // Breaks: the key of a money link stays in the browser's cache, as part of the address of a page that was kept.
  it('keep nothing of the page of a money link', () => {
    for (const link of ['/m#code', '/mt#code.note', '/m', '/mt/', '/m?a=1#code', `/claim/${'ab'.repeat(36)}?network=mainnet#s=key`]) expect(ruleFor(link, 'navigate')).toBeUndefined()
    for (const other of ['/claims', '/me', '/mtx']) expect(ruleFor(other, 'navigate')).toBeDefined()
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

  // Breaks: without a connection Home is bare text, once the browser has thrown the files of the page away.
  it.each([
    '/_next/static/chunks/app/dashboard/page-43515c65b7ac793d.js?dpl=dpl_1',
    '/_next/static/css/b4ac8a46d3f65cb4.css?dpl=dpl_1',
    '/_next/static/media/110cbef534704ef8-s.p.woff2?dpl=dpl_1',
    '/_next/image?url=%2Ftokens%2Fxlm.png&w=96&q=75&dpl=dpl_1',
  ])('keep %s once a page has used it', (address) => {
    // By its whole address, release and all: a page is never given a file of another release.
    expect(ruleFor(address, 'no-cors')).toEqual({
      urlPattern: expect.anything(),
      handler: 'CacheFirst',
      options: { cacheName: 'files', expiration: { maxEntries: 200 } },
    })
  })

  // Breaks: a part of the private payments that only a few people open, 2 MB, is kept twice.
  it.each([
    '/_next/static/media/stellar_private_payments_web_bg.b8979f2d.wasm?dpl=dpl_1',
    '/_next/image?url=%2Fapi%2Fissuer-logo%3Fcode%3DUSDY&w=96&q=75',
    'https://somebody.example/_next/static/chunks/1.js',
  ])('leave %s to the browser too', (address) => {
    expect(ruleFor(address, 'no-cors')).toBeUndefined()
  })

  it('have options, which next-pwa adds the offline page to and stops the build without', () => {
    for (const rule of file.exports) expect(rule.options).toBeDefined()
  })
})

// Breaks: every new visitor pays for all of Veil, 4 MB of mobile data, while the first page still loads.
describe('what is fetched beforehand', () => {
  it('is the offline page with its own files, and nothing else', () => {
    // Without the first list next-pwa adds all of public/.
    expect(mockGiven.additionalManifestEntries).toEqual([expect.objectContaining({ url: '/offline' })])
    expect(mockGiven.chunks).toEqual(['main-app', 'app/layout', 'app/not-found', 'app/offline/page'])
  })

  it('has the fonts that a page asks for at once, not the ones for other alphabets', () => {
    const left = (name: string) => mockGiven.buildExcludes?.some((rule) => rule.test(name))
    expect(left('static/media/ab00a911ac2adf48-s.woff2')).toBe(true)
    expect(left('static/media/110cbef534704ef8-s.p.woff2')).toBe(false)
    expect(left('static/chunks/main-app-9bcdf8e770e80f72.js')).toBe(false)
  })

  const entries = () => [{ url: '/_next/static/chunks/1031-be25aa0d1f44112b.js', revision: 'be25aa0d1f44112b' }]
  const build = (deployed: object) => {
    config.webpack({ resolve: { modules: [] }, module: { rules: [] } }, { config: deployed, buildId: 'build-1' })
    return mockGiven.manifestTransforms?.[0](entries()).manifest
  }

  // Breaks: no file that is kept is ever found, because a page asks for it with ?dpl= at the end. Offline, a page
  // not opened before is then the browser's "This page couldn't load".
  it("has the addresses that the pages ask for, with the release's id", () => {
    // Without a revision Workbox takes the file out of the browser's own cache, where the page has just put it.
    expect(build({ deploymentId: 'dpl_1' })).toEqual([{ url: '/_next/static/chunks/1031-be25aa0d1f44112b.js?dpl=dpl_1' }])
  })

  // Breaks: after the next release the worker keeps the offline page of the one before. That page asks for files
  // that are gone, and Next's own build id does not tell them apart: it is the same for every deployment.
  it('has the offline page of this release', () => {
    build({ deploymentId: 'dpl_1' })
    expect(mockGiven.additionalManifestEntries).toEqual([{ url: '/offline', revision: 'dpl_1' }])
    build({})
    expect(mockGiven.additionalManifestEntries).toEqual([{ url: '/offline', revision: 'build-1' }])
  })

  it.each([{}, { deploymentId: 'dpl_1', supportsImmutableAssets: true }])('has them as they are when Next adds no id', (deployed) => {
    expect(build(deployed)).toEqual([{ url: '/_next/static/chunks/1031-be25aa0d1f44112b.js' }])
  })
})

// Breaks: somebody who was here before keeps the old answers of Horizon in their browser.
it('a new worker deletes what the older ones kept, and leaves its own files', async () => {
  expect(mockGiven.importScripts).toEqual(['/forget-old-caches.js'])
  const kept = new Set(['cross-origin', 'apis', 'others', 'static-data-assets', 'start-url', 'pages', 'files', 'veil-ians', 'workbox-precache-v2-https://app.useveilapp.xyz/'])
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
