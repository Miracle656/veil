/**
 * Copies the website's own code for DeFi, and its reader of orders in naira, into the app: `shared/lib` mirrors
 * `frontend/wallet/lib`, and `shared/hooks` its hooks, for the files listed here.
 *
 *   node scripts/copy-shared.mjs           writes the copy
 *   node scripts/copy-shared.mjs --check   says what is out of date, and changes nothing
 *
 * Because the folders match, `./network` in a copied file lands on OUR
 * `shared/lib/network.ts`. The files in OURS are written for the app and are
 * never overwritten. shared/__tests__/copyShared.test.ts makes the copy again and
 * fails when the website has moved on.
 *
 * Three things change on the way, and nothing else:
 *   - `@/lib/x` and `@/hooks/x` become relative paths;
 *   - a file that uses the browser's `localStorage`, `window`, `fetch` or
 *     `DOMException` gets the app's own from `shared/lib/onPhone.ts`;
 *   - a line at the top says where the file comes from.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const APP = join(HERE, '..', 'shared')
export const WEBSITE = join(HERE, '..', '..', 'wallet')

/** What is copied, by path without `.ts`. */
export const COPIED = [
  // Perps, with the price guard.
  'lib/perps', 'lib/perpsMarkets', 'lib/perpsMarketData', 'lib/priceGuard', 'lib/sep40', 'lib/reflectorHistory', 'lib/payPerUse',
  // Pools.
  'lib/lpPositions', 'lib/pools/account', 'lib/pools/amounts', 'lib/pools/build', 'lib/pools/checks', 'lib/pools/list',
  'lib/pools/refused', 'lib/pools/send', 'lib/pools/unconfirmed',
  // Yield.
  'lib/blend', 'lib/blendDeposits', 'lib/blendReserves', 'lib/blendStatus', 'lib/defindex',
  'lib/yield/check', 'lib/yield/free', 'lib/yield/labels', 'lib/yield/lend', 'lib/yield/lender', 'lib/yield/lookUp', 'lib/yield/mainnet',
  'lib/yield/move', 'lib/yield/open', 'lib/yield/openToAll', 'lib/yield/places', 'lib/yield/ready', 'lib/yield/spending',
  'lib/yield/testUsdc', 'lib/yield/testnet', 'lib/yield/unfinished', 'lib/yield/units', 'lib/yield/venues',
  // Deposit addresses, and paying them.
  'lib/accountDeposits', 'lib/depositAddresses', 'lib/depositKind', 'lib/depositNetworks', 'lib/depositPayee', 'lib/depositToPay',
  'lib/depositsKept', 'lib/depositsOpen', 'lib/depositsPaid', 'lib/muxedDeposits', 'lib/muxedPayment', 'lib/spendingAddress',
  'lib/spendingPayment', 'lib/spendingReady', 'lib/walletSetup',
  // How an order in naira stands.
  'lib/nairaOrderState',
  // What belongs to a swap in Activity, and what a contract call moved.
  'lib/exchangeFee', 'lib/whatMoved',
  // Agent limits, with x402.
  'lib/x402', 'lib/v2/agentLimits', 'lib/v2/config', 'lib/v2/relay', 'lib/v2/submit', 'lib/v2/test',
  // Dollars from another chain.
  'lib/bringInFound', 'lib/cctp', 'lib/cctpChains', 'lib/cctpDeposit', 'lib/evmWallets', 'lib/findTransfers', 'lib/unfinishedTransfers',
  // Money links.
  'lib/linkCode', 'lib/moneyLink',
  // What an app that is connected may ask for.
  'lib/connect', 'lib/connectInvoke',
  // What those stand on.
  'lib/assets', 'lib/feeBump', 'lib/fees', 'lib/fetchPrice', 'lib/horizonAsk', 'lib/horizonError', 'lib/reserves', 'lib/rpcAsk',
  'lib/rpcOptions', 'lib/sorobanRead', 'lib/sorobanTx', 'lib/submitClassic', 'lib/testMoney', 'lib/testnetStorage', 'lib/timeLimit',
  'lib/trustlines', 'lib/txFailed', 'lib/txUnconfirmed', 'lib/txValidity', 'lib/unconfirmed',
  // The hooks that are plain React.
  'hooks/useDepositsPaid', 'hooks/usePerps', 'hooks/usePools', 'hooks/useReads', 'hooks/useYield',
]

/** Written for the app, in the place of the website's file of the same name. `onPhone` and `deviceStore` have none. */
export const OURS = [
  'lib/agentAssistant', 'lib/assistantAllowance', 'lib/currency', 'lib/deviceStore', 'lib/deviceStore.web', 'lib/network', 'lib/onPhone',
  'lib/passkeyAuth', 'lib/passkeyOutcome', 'lib/passkeySigner', 'lib/platformFee', 'lib/v2/passkey', 'lib/walletInvoke',
]

/** The browser's things that a phone does not have, or has otherwise. */
const FROM_PHONE = ['DOMException', 'fetch', 'localStorage', 'window']

/** The code of a file without its comments and its texts, so that a word in a sentence counts for nothing. */
const codeOnly = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")

const relativeTo = (file, target) => {
  const path = posix.relative(posix.dirname(file), target)
  return path.startsWith('.') ? path : `./${path}`
}

/** The website's `source` of `file` ("lib/pools/send") as the app has it. */
export function forApp(file, source) {
  const paths = source.replace(/(['"])@\/((?:lib|hooks)\/[^'"]+)\1/g, (_, quote, target) => `${quote}${relativeTo(file, target)}${quote}`)
  const code = codeOnly(paths)
  const wanted = FROM_PHONE.filter((name) => new RegExp(`(?<![.\\w$])${name}(?![\\w$]|\\s*:)`).test(code))
  const lines = [
    `// Copied from frontend/wallet/${file}.ts by scripts/copy-shared.mjs. Change it there, then run the script.`,
    ...(wanted.length > 0 ? [`import { ${wanted.join(', ')} } from '${relativeTo(file, 'lib/onPhone')}'`] : []),
  ]
  // 'use client' means nothing here, and would have to be first.
  return `${lines.join('\n')}\n${paths.replace(/^'use client'\n+/, '')}`
}

const sourceOf = (file) => readFileSync(join(WEBSITE, `${file}.ts`), 'utf8')

/** Every file in shared/, by path without `.ts`, leaving its tests out. */
function present(dir = APP) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : present(path)
    return /\.tsx?$/.test(name) ? [relative(APP, path).split('\\').join('/').replace(/\.tsx?$/, '')] : []
  })
}

/** What is wrong with the copy, one sentence each. Empty when it is as the website is now. */
export function outOfDate() {
  const wrong = []
  for (const file of COPIED) {
    if (!existsSync(join(WEBSITE, `${file}.ts`))) wrong.push(`${file}: the website has no such file any more`)
    else if (!existsSync(join(APP, `${file}.ts`))) wrong.push(`${file}: not copied yet`)
    else if (readFileSync(join(APP, `${file}.ts`), 'utf8') !== forApp(file, sourceOf(file))) wrong.push(`${file}: the website has moved on, or the copy was changed by hand`)
  }
  for (const file of OURS) if (!existsSync(join(APP, `${file}.ts`))) wrong.push(`${file}: the app's own file is missing`)
  for (const file of present()) if (!COPIED.includes(file) && !OURS.includes(file)) wrong.push(`${file}: on no list in scripts/copy-shared.mjs`)
  return wrong
}

function copy() {
  for (const file of present()) if (!COPIED.includes(file) && !OURS.includes(file)) rmSync(join(APP, `${file}.ts`), { force: true })
  for (const file of COPIED) {
    const to = join(APP, `${file}.ts`)
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, forApp(file, sourceOf(file)))
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!process.argv.includes('--check')) copy()
  const wrong = outOfDate()
  if (wrong.length > 0) {
    console.error(wrong.join('\n'))
    process.exit(1)
  }
  console.log(`${COPIED.length} files are as the website has them.`)
}
