/** @jest-environment node */
/**
 * Every text of the wallet in its own face. next/font names its classes by a
 * hash that holds the id of the deployment, and on 23 December 2026 a build
 * cache gave the page and the styles different ones: the live site was in Times.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

// Only our own settings are asked, not the service worker's.
jest.mock('next-pwa', () => () => (settings: unknown) => settings)
jest.mock('next-pwa/cache', () => [])

const read = (file: string) => readFileSync(join(__dirname, '../..', file), 'utf8')

// Breaks: a face is loaded and named only by next/font's class, and the text falls back to Times when that name differs.
it('every face that the layout loads is named in the styles themselves', () => {
  const layout = read('app/layout.tsx')
  const loaded = [...layout.matchAll(/= (\w+)\(\{[^}]*variable: "(--font-[\w-]+)"/g)].map(([, face, variable]) => ({ face, variable }))
  expect(loaded.map(({ face }) => face).sort()).toEqual(['Anton', 'Inconsolata', 'Inter', 'Lora'])
  const root = /:root \{([\s\S]*?)\n\}/.exec(read('app/globals.css'))![1]
  for (const { face, variable } of loaded) expect(root).toContain(`${variable}: "${face}", "${face} Fallback";`)
})

// Breaks: the styles come from the cache of an older deployment, and the browser fetches every font twice.
it('a build cache is used only for the deployment that made it', () => {
  const { webpack } = require('../../next.config.js')
  const version = (deploymentId?: string) => webpack(
    { cache: { version: 'v' }, resolve: { modules: [] }, module: { rules: [] } },
    { config: { deploymentId } },
  ).cache.version
  expect(version('one')).not.toBe(version('two'))
  expect(version()).toBe('v')
})
