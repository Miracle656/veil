#!/usr/bin/env node
// Makes the two throwaway testnet accounts that the wallet's testnet features
// pay fees from, funds each with Friendbot, and writes their secret keys to
// .env.local. Testnet only: these accounts hold Friendbot's test XLM and
// nothing else.
//
//   npm run setup:testnet                    (from frontend/wallet)
//   npm run setup:testnet -- --file <path>     (another env file)
//
// A key that is already set is left alone, and no secret key is printed.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'

const FRIENDBOT = 'https://friendbot.stellar.org'
const HORIZON = 'https://horizon-testnet.stellar.org'

const KEYS = [
  {
    name: 'V2_RELAYER_SECRET_KEY',
    pays: "Veil's fee payer: /v2-test, /agent-limits and Veil's x402 facilitator",
  },
  {
    name: 'CCTP_RELAYER_SECRET_KEY',
    pays: 'delivering USDC sent from Base Sepolia: /receive/other-chain',
  },
]

function option(flag) {
  const i = process.argv.indexOf(flag)
  return i > 0 ? process.argv[i + 1] : undefined
}

function escape(name) {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// The value set for `name`, or '' when it is missing, empty or commented out.
function valueOf(text, name) {
  const match = text.match(new RegExp(`^[ \\t]*${escape(name)}[ \\t]*=(.*)$`, 'm'))
  return match ? match[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim() : ''
}

// Sets `name` on its empty line if there is one (as in a copy of
// .env.example), otherwise adds a line at the end.
function withValue(text, name, value) {
  const empty = new RegExp(`^[ \\t]*${escape(name)}[ \\t]*=[ \\t]*(['"]?)\\1[ \\t]*$`, 'm')
  if (empty.test(text)) return text.replace(empty, `${name}=${value}`)
  const separator = text === '' || text.endsWith('\n') ? '' : '\n'
  return `${text}${separator}${name}=${value}\n`
}

async function fund(publicKey) {
  const res = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(publicKey)}`)
  if (!res.ok) throw new Error(`Friendbot answered ${res.status}. Try again in a minute.`)
  const account = await fetch(`${HORIZON}/accounts/${publicKey}`)
  if (!account.ok) throw new Error(`the new account is not on testnet yet (Horizon answered ${account.status})`)
  const { balances } = await account.json()
  return balances.find((b) => b.asset_type === 'native')?.balance ?? 'some'
}

async function main() {
  const file = resolve(option('--file') ?? '.env.local')
  let text = existsSync(file) ? readFileSync(file, 'utf8') : ''

  for (const key of KEYS) {
    if (valueOf(text, key.name)) {
      console.log(`${key.name} is already set in ${file}, so it was left alone.`)
      continue
    }
    const pair = Keypair.random()
    const xlm = await fund(pair.publicKey())
    text = withValue(text, key.name, pair.secret())
    // Written after each account, so a failure later never loses a funded key.
    writeFileSync(file, text, { mode: 0o600 })
    console.log(`${key.name}: a new testnet account, ${pair.publicKey()}, funded with ${xlm} test XLM by Friendbot. It pays the fees for ${key.pays}.`)
  }

  if (!valueOf(text, 'ANTHROPIC_API_KEY')) {
    console.log('Optional: add your own ANTHROPIC_API_KEY to the same file for "Ask the assistant" on /agent-limits. Without it, that section says the assistant is not set up.')
  }
  console.log('Done. Start the wallet with `npm run dev`, or restart it if it is running.')
}

main().catch((error) => {
  console.error(`setup:testnet stopped: ${error.message}`)
  process.exit(1)
})
