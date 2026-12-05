#!/usr/bin/env node
/**
 * Read-only mainnet check for docs/RESTAKING_DECISION.md (issue #1296).
 *
 * What this does: reads the deployed Blend contracts on Stellar mainnet over
 * Soroban RPC and prints what it finds, with the ledger each read was made at.
 * Contract ids that are not hard-coded below are read from chain (the backstop
 * stores its LP token, emitter and pool factory in its own instance storage).
 *
 * What this does NOT do: it signs and submits nothing, and moves no value.
 * There are no transaction hashes because there are no transactions. View
 * calls (get_config, reward_zone, ...) are made with simulateTransaction,
 * which executes the contract against current ledger state without
 * submitting anything.
 *
 * Usage:
 *   node scripts/restaking-mainnet-read.mjs [rpc-url]
 *   (default rpc-url: https://rpc.lightsail.network)
 *
 * Needs @stellar/stellar-sdk, resolved from frontend/mobile/node_modules
 * (run `npm ci` in frontend/mobile first).
 */

import { createRequire } from 'node:module'

const require = createRequire(new URL('../frontend/mobile/package.json', import.meta.url))
const { rpc, xdr, contract, scValToNative, nativeToScVal, Address, Contract, TransactionBuilder, Account, Keypair, Networks } =
  require('@stellar/stellar-sdk')

const RPC_URL = process.argv[2] ?? 'https://rpc.lightsail.network'
// Only the host is ever printed. Some providers put the API key in the path of
// the URL, and this script's output is meant to be pasted into a document.
const RPC_HOST = new URL(RPC_URL).host

// The two ids that are the starting point. Everything else is read from chain.
// Pool: the Blend v2 "Fixed" pool. Backstop: the Blend v2 backstop (also read
// back from the pool's own instance storage below, as a cross-check).
const POOL_ID = 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD'

// Blend's published v2 pools, from blend-capital/blend-utils mainnet.contracts.json
// (commit d5bfbaf4fec4df66b35ff52b98b3b2db38a83c9d, keys FixedV2 and YieldBloxV2).
// Read in step 4 alongside whatever the backstop's reward zone lists, because the
// pool factory has no function that lists the pools it deployed.
const PUBLISHED_POOLS = [POOL_ID, 'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS']

// SEP-41 functions. A contract that has none of these is not a token.
const SEP41 = ['transfer', 'transfer_from', 'approve', 'balance', 'allowance', 'burn', 'burn_from', 'decimals', 'name', 'symbol']

// Pool status codes, from blend-contracts-v2 pool/src/pool/status.rs.
const POOL_STATUS = {
  0: 'admin active',
  1: 'active',
  2: 'admin on ice',
  3: 'on ice (borrowing disabled; supply, repay and withdraw still work)',
  4: 'admin frozen',
  5: 'frozen (borrowing and supplying disabled)',
  6: 'setup',
}

const server = new rpc.Server(RPC_URL)
// Simulation needs a source account but never checks it exists.
const SIM_SOURCE = new Account(Keypair.random().publicKey(), '0')

async function instance(id) {
  const entry = await server.getContractData(id, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent)
  const inst = entry.val.contractData().val().instance()
  const storage = {}
  for (const e of inst.storage() ?? []) {
    const key = scValToNative(e.key())
    storage[Array.isArray(key) ? key.join(':') : String(key)] = scValToNative(e.val())
  }
  const ex = inst.executable()
  const wasmHash = ex.switch().name === 'contractExecutableWasm' ? ex.wasmHash().toString('hex') : null
  return { wasmHash, storage, lastModified: entry.lastModifiedLedgerSeq }
}

async function functions(wasmHashHex) {
  const wasm = await server.getContractWasmByHash(Buffer.from(wasmHashHex, 'hex'))
  return contract.Spec.fromWasm(wasm).funcs().map((f) => f.name().toString())
}

async function view(id, fn, ...args) {
  const tx = new TransactionBuilder(SIM_SOURCE, { fee: '100', networkPassphrase: Networks.PUBLIC })
    .addOperation(new Contract(id).call(fn, ...args))
    .setTimeout(30)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${id}.${fn}: ${sim.error}`)
  return { value: scValToNative(sim.result.retval), ledger: sim.latestLedger }
}

const addr = (a) => nativeToScVal(Address.fromString(a), { type: 'address' })
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))

async function main() {
  const latest = await server.getLatestLedger()
  const net = await server.getNetwork()
  if (net.passphrase !== Networks.PUBLIC) throw new Error(`${RPC_HOST} is not mainnet: ${net.passphrase}`)
  console.log(`RPC ${RPC_HOST}, mainnet, latest ledger ${latest.sequence}\n`)

  // 1. The pool: is a bToken a token?
  const pool = await instance(POOL_ID)
  const poolFns = await functions(pool.wasmHash)
  console.log('1. Pool', POOL_ID)
  console.log('   name (instance storage):', pool.storage.Name)
  console.log('   wasm hash (instance):', pool.wasmHash)
  console.log('   deployed functions:', poolFns.length, '-', poolFns.join(', '))
  console.log('   SEP-41 functions present:', json(SEP41.filter((f) => poolFns.includes(f))))
  const cfg = await view(POOL_ID, 'get_config')
  console.log(`   get_config @ledger ${cfg.ledger}:`, json(cfg.value))
  console.log(`   status ${cfg.value.status} = ${POOL_STATUS[cfg.value.status]}`)
  console.log('   backstop (instance storage):', pool.storage.Backstop)

  // 2. The backstop and the ids it stores.
  const BACKSTOP_ID = pool.storage.Backstop
  const backstop = await instance(BACKSTOP_ID)
  const bFns = await functions(backstop.wasmHash)
  console.log('\n2. Backstop', BACKSTOP_ID)
  console.log('   wasm hash (instance):', backstop.wasmHash)
  console.log('   deployed functions:', bFns.join(', '))
  console.log('   SEP-41 functions present (are backstop shares a token?):', json(SEP41.filter((f) => bFns.includes(f))))
  console.log('   instance storage:', json(backstop.storage))
  const pd = await view(BACKSTOP_ID, 'pool_data', addr(POOL_ID))
  // q4w_pct is SCALAR_7 (1e7 = 100%). The pool goes on ice at >= 30% queued
  // or when blnd^4 * usdc is under the threshold (see status.rs); frozen at >= 60%.
  const q4wPct = Number(pd.value.q4w_pct) / 1e5
  console.log(`   pool_data(Fixed pool) @ledger ${pd.ledger}:`, json(pd.value))
  console.log(`   -> ${q4wPct}% of backstop shares queued for withdrawal; backing per pool_data: ${Number(pd.value.blnd) / 1e7} BLND, ${Number(pd.value.usdc) / 1e7} USDC`)

  // 3. The backstop token (Comet LP) and the emitter.
  const COMET_ID = backstop.storage.BToken
  const comet = await instance(COMET_ID)
  const cFns = await functions(comet.wasmHash)
  console.log('\n3. Backstop token (backstop instance storage "BToken")', COMET_ID)
  console.log('   SEP-41 functions present:', json(SEP41.filter((f) => cFns.includes(f))))
  for (const fn of ['get_tokens', 'symbol']) {
    if (!cFns.includes(fn)) continue
    const r = await view(COMET_ID, fn)
    console.log(`   ${fn} @ledger ${r.ledger}:`, json(r.value))
  }
  const supply = await view(COMET_ID, 'get_total_supply')
  console.log(`   get_total_supply @ledger ${supply.ledger}: ${supply.value}`)
  for (const t of (await view(COMET_ID, 'get_tokens')).value) {
    const w = await view(COMET_ID, 'get_normalized_weight', addr(t))
    const bal = await view(COMET_ID, 'get_balance', addr(t))
    const sym = await view(t, 'symbol')
    console.log(`   ${sym.value} ${t} weight ${w.value}, pool balance ${bal.value} @ledger ${bal.ledger}`)
  }
  console.log('   emitter (backstop instance storage "Emitter"):', backstop.storage.Emitter)
  const emBackstop = await view(backstop.storage.Emitter, 'get_backstop')
  console.log(`   emitter.get_backstop @ledger ${emBackstop.ledger}:`, emBackstop.value)
  const lastDistro = await view(backstop.storage.Emitter, 'get_last_distro', addr(BACKSTOP_ID))
  console.log(`   emitter.get_last_distro(backstop) @ledger ${lastDistro.ledger}: ${lastDistro.value} (${new Date(Number(lastDistro.value) * 1000).toISOString()})`)
  console.log('   pool factory (backstop instance storage "PoolFact"):', backstop.storage.PoolFact)
  const isPool = await view(backstop.storage.PoolFact, 'is_pool', addr(POOL_ID))
  console.log(`   pool_factory.is_pool(Fixed pool) @ledger ${isPool.ledger}:`, isPool.value)

  // 4. Every pool in the reward zone plus Blend's published pools: what can be posted as collateral?
  const rz = await view(BACKSTOP_ID, 'reward_zone')
  console.log(`\n4. Reward zone @ledger ${rz.ledger}: ${rz.value.length} pool(s) ${json(rz.value)}`)
  for (const p of [...new Set([...rz.value, ...PUBLISHED_POOLS])]) {
    const pi = await instance(p)
    const pc = await view(p, 'get_config')
    const list = await view(p, 'get_reserve_list')
    const fromFactory = await view(backstop.storage.PoolFact, 'is_pool', addr(p))
    const reserves = []
    for (const r of list.value) {
      let sym = '?'
      try { sym = (await view(r, 'symbol')).value } catch { /* not a token we can read */ }
      reserves.push(`${sym} ${r}`)
    }
    const bd = await view(BACKSTOP_ID, 'pool_data', addr(p))
    console.log(`   - ${p} "${pi.storage.Name}" status ${pc.value.status} (${POOL_STATUS[pc.value.status]}), factory pool: ${fromFactory.value}, @ledger ${list.ledger}`)
    console.log(`     backstop take rate ${pc.value.bstop_rate / 1e5}%, oracle ${pc.value.oracle}, backstop q4w ${Number(bd.value.q4w_pct) / 1e5}%, backing ${Number(bd.value.blnd) / 1e7} BLND / ${Number(bd.value.usdc) / 1e7} USDC`)
    for (const r of reserves) console.log(`       ${r}`)
  }

  console.log('\nRead-only. Nothing was signed or submitted.')
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(1)
})
