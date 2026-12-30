#!/usr/bin/env node
/**
 * Uses Veil's hackathon pages the way the README's "Try it" steps say, with nobody at the keyboard: Chrome with a
 * software passkey, on Stellar's testnet. Each page gets a visitor of its own, who makes a new wallet there. Every
 * transaction the pages show is then looked up on Stellar itself.
 *
 *   npm run demo                                  the live site
 *   npm run demo -- http://localhost:3000         your own copy (npm run dev)
 *   npm run demo -- --only perps,yield            some of the pages
 *   npm run demo -- --watch                       with the windows open
 *
 * Ends with exit code 0 when every step worked and Stellar has every transaction, and with 1 otherwise.
 */
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LIVE, readArgs } from './args.mjs'
import { explorerUrl, findTransaction, readGuard } from './ledger.mjs'
import { PAGES, PATHS } from './pages.mjs'
import { openBrowser, openVisitor } from './visitor.mjs'

const PICTURES = fileURLToPath(new URL('./results/', import.meta.url))

const args = readArgs(process.argv.slice(2), Object.keys(PAGES))
if (args.error) {
  console.error(args.error)
  process.exit(1)
}

console.log(`Veil at ${args.url}, on Stellar's testnet, with a software passkey.\n`)

const guard = readGuard().then(
  (said) => ({ ok: true, said }),
  (error) => ({ ok: false, said: error.message }),
)

const browser = await openBrowser({ watch: args.watch })

async function visit(key) {
  const visitor = await openVisitor(browser, { name: key, url: args.url })
  try {
    await PAGES[key].visit(visitor)
    return { key, steps: visitor.steps }
  } catch (error) {
    mkdirSync(PICTURES, { recursive: true })
    const picture = `${PICTURES}${key}.png`
    await visitor.page.screenshot({ path: picture, fullPage: true }).catch(() => {})
    return { key, steps: visitor.steps, stopped: error.message.split('\n')[0], picture }
  }
}

let visits = []
if (args.url === LIVE) {
  visits = await Promise.all(args.pages.map(visit))
} else {
  // `npm run dev` builds a page when it is first asked for, and then loads every open one again, which
  // would interrupt the others. So all are built first, and the visitors come one after the other.
  console.log('Your own copy: its pages are built first, and then visited one after the other.')
  for (const path of PATHS) await fetch(args.url + path)
  for (const key of args.pages) visits.push(await visit(key))
}
await browser.close()

let transactions = 0
let missing = 0
for (const { key, steps, stopped, picture } of visits) {
  console.log(`\n${PAGES[key].title}`)
  for (const step of steps) {
    console.log(`  ${step.what}`)
    for (const hash of step.hashes) {
      const found = await findTransaction(hash)
      if (found.ok) transactions++
      else missing++
      console.log(`      ${found.said}  ${explorerUrl(hash)}`)
    }
  }
  if (stopped) console.log(`  STOPPED: ${stopped}\n  What the page showed: ${picture}`)
}

const { ok, said } = await guard
console.log(`\nPrice guard, on mainnet (read only)\n  ${said}`)

const worked = visits.filter((visit) => !visit.stopped).length
console.log(
  `\n${worked} of ${visits.length} pages worked. Stellar has ${transactions} of their ${transactions + missing} transactions.`,
)
process.exitCode = ok && worked === visits.length && missing === 0 ? 0 : 1
