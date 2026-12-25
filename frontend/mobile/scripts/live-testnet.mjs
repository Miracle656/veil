/**
 * Tries the app's DeFi services on Stellar's testnet, as the app would: the same
 * files, the same SDK, with keys made for the run and thrown away after it.
 *
 *   node scripts/live-testnet.mjs            everything
 *   node scripts/live-testnet.mjs perps      only what has that word in its name
 *   node scripts/live-testnet.mjs --record   writes the answers down for the tests
 *
 * It needs the internet, and is not part of `npm test`. It never touches mainnet.
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const mobile = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const names = args.filter((arg) => arg !== '--record')
const { status } = spawnSync(
  process.execPath,
  [join(mobile, 'node_modules', 'jest', 'bin', 'jest.js'), '--config', 'scripts/live/jest.config.js', '--runInBand', '--silent=false', ...(names.length > 0 ? ['-t', names.join('|')] : [])],
  { cwd: mobile, stdio: 'inherit', env: { ...process.env, ...(args.includes('--record') && { VEIL_RECORD: '1' }) } },
)
process.exit(status ?? 1)
