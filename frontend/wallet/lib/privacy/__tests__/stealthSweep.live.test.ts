/**
 * @jest-environment node
 *
 * Testnet run of a stealth receipt end to end (#1323): the real `stealth.ts`
 * (#1370's ed25519 module) and `stealthSweep.ts`, against Stellar testnet,
 * with nothing mocked but this device's storage and the two feature flags
 * (privacy preview and NEXT_PUBLIC_STEALTH_FEATURE_FLAG), both forced on.
 *
 * Skipped unless `STEALTH_LIVE=1`, so `npm test` never touches the network:
 *
 *   cd frontend/wallet && STEALTH_LIVE=1 npx jest lib/privacy/__tests__/stealthSweep.live.test.ts
 *
 * Steps, each printed with its full transaction hash:
 *   1. Deploy a fresh Veil wallet from the testnet factory (a P-256 key made
 *      here stands in for the passkey; only its public half is used).
 *   2. Derive the stealth meta keys the way the wallet does: from
 *      `signPrivacyKeyDerivation` by a spending-account key.
 *   3. Sender: derive a one-time address from the meta-address
 *      (`createStealthPayment`) and pay it 20 XLM with `createAccount`.
 *   4. Recipient: `ingestStealthPayment` with the sender's ephemeral key, then
 *      the sweep. By default it waits out the real 15 to 45 minute delay and
 *      lets `runDueStealthSweeps` (the card's executor) sweep it; with
 *      `STEALTH_LIVE_FORCE=1` it uses "Sweep now" instead.
 *   5. Check the wallet's XLM balance on chain went up by exactly the swept amount.
 */

import { generateKeyPairSync } from 'crypto'
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
} from '@stellar/stellar-sdk'
import { computeWalletAddress } from '@veil/sdk'

import { NETWORKS } from '../../network'
import { signPrivacyKeyDerivation } from '../keys'
import {
  bytesToHex,
  createStealthPayment,
  deriveStealthKeys,
  keyMaterialFromSeed,
  metaAddressFromKeys,
} from '../stealth'
import {
  executeStealthSweep,
  getPendingStealthSweeps,
  ingestStealthPayment,
  parseAmountToStroops,
  runDueStealthSweeps,
} from '../stealthSweep'

const mockStorage: Record<string, string> = {}
jest.mock('../../walletStorage', () => ({
  walletLocal: {
    getItem: (key: string) => mockStorage[key] ?? null,
    setItem: (key: string, value: string) => {
      mockStorage[key] = value
    },
    removeItem: (key: string) => {
      delete mockStorage[key]
    },
  },
  walletSession: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
}))
jest.mock('../config', () => ({
  ...jest.requireActual('../config'),
  isPrivacyEnabled: () => true,
  isStealthEnabled: () => true,
  assertStealthEnabled: () => undefined,
}))
jest.mock('../../network', () => {
  const actual = jest.requireActual('../../network')
  return { ...actual, getNetwork: () => actual.NETWORKS.testnet }
})

const live = process.env.STEALTH_LIVE === '1'
const force = process.env.STEALTH_LIVE_FORCE === '1'
const net = NETWORKS.testnet
const PASSPHRASE = Networks.TESTNET
const RP_ID = 'veil-stealth-live.test'
const link = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`

async function friendbot(kp: Keypair): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const res = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`).catch(() => null)
    if (res?.ok) return
  }
  throw new Error(`friendbot failed for ${kp.publicKey()}`)
}

async function submitSoroban(server: SorobanRpc.Server, source: Keypair, op: ReturnType<Contract['call']>) {
  const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(60)
    .build()
  const prepared = await server.prepareTransaction(tx)
  prepared.sign(source)
  const sent = await server.sendTransaction(prepared)
  if (sent.status === 'ERROR') throw new Error(`rejected: ${sent.errorResult?.result().switch().name}`)
  const done = await server.pollTransaction(sent.hash, { attempts: 30 })
  if (done.status !== 'SUCCESS') throw new Error(`${sent.hash}: ${done.status}`)
  return { hash: sent.hash, result: done }
}

async function walletXlm(server: SorobanRpc.Server, source: Keypair, wallet: string): Promise<bigint> {
  const sac = new Contract(Asset.native().contractId(PASSPHRASE))
  const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(sac.call('balance', new Address(wallet).toScVal()))
    .setTimeout(60)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (!SorobanRpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error('balance simulation failed')
  return BigInt(scValToNative(sim.result.retval))
}

;(live ? it : it.skip)(
  'pays a one-time stealth address on testnet and sweeps it into a Veil wallet',
  async () => {
    const rpc = new SorobanRpc.Server(net.rpcUrl)
    const horizon = new Horizon.Server(net.horizonUrl)
    const feePayer = Keypair.random()
    const sender = Keypair.random()
    await Promise.all([friendbot(feePayer), friendbot(sender)])

    // 1. A fresh Veil wallet.
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
    const passkeyPublic = new Uint8Array(
      Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]),
    )
    const wallet = computeWalletAddress(net.factoryContractId, passkeyPublic, PASSPHRASE)
    const deploy = await submitSoroban(
      rpc,
      feePayer,
      new Contract(net.factoryContractId).call(
        'deploy',
        nativeToScVal(passkeyPublic, { type: 'bytes' }),
        nativeToScVal(new TextEncoder().encode(RP_ID), { type: 'bytes' }),
        nativeToScVal(new TextEncoder().encode(`https://${RP_ID}`), { type: 'bytes' }),
      ),
    )
    mockStorage.invisible_wallet_address = wallet
    console.log(`1. wallet ${wallet}\n   deploy ${deploy.hash}`)

    // 2. Meta keys, derived as the wallet derives them.
    // Exactly what getStealthMetaKeys does with the unlocked spending key.
    const metaKeys = deriveStealthKeys(keyMaterialFromSeed(signPrivacyKeyDerivation(feePayer).signature))
    const meta = metaAddressFromKeys(metaKeys)
    console.log(`2. meta-address ${meta}`)

    // 3. The sender pays a one-time address.
    const created = createStealthPayment(meta)
    const payment = {
      oneTimePublicKey: created.stealthAddress,
      ephemeralPublicKey: bytesToHex(created.ephemeralPublicKey),
    }
    const payTx = new TransactionBuilder(await horizon.loadAccount(sender.publicKey()), {
      fee: BASE_FEE,
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(Operation.createAccount({ destination: payment.oneTimePublicKey, startingBalance: '20' }))
      .setTimeout(60)
      .build()
    payTx.sign(sender)
    const paid = await horizon.submitTransaction(payTx)
    console.log(
      `3. one-time address ${payment.oneTimePublicKey}\n   ephemeral key ${payment.ephemeralPublicKey}\n   payment ${paid.hash}`,
    )

    // 4. Recipient: import and sweep.
    const before = await walletXlm(rpc, feePayer, wallet)
    const record = await ingestStealthPayment({ ephemeralPublicKey: payment.ephemeralPublicKey, metaKeys })
    console.log(`4. queued ${record.amount} XLM, delay ${record.delaySeconds}s${force ? ' (skipped: Sweep now)' : ''}`)

    let txHash: string
    if (force) {
      ;({ txHash } = await executeStealthSweep(record.id, { metaKeys, force: true }))
    } else {
      // The card's executor ticks every 15 s; do the same until it sweeps.
      for (;;) {
        const [result] = (await runDueStealthSweeps({ metaKeys })).filter((r) => r.id === record.id)
        if (result?.txHash) {
          txHash = result.txHash
          break
        }
        // A network blip leaves the sweep pending and the next tick retries it,
        // as in the app; anything else is a real failure.
        if (result?.error && !result.error.startsWith('Could not reach the network')) throw new Error(result.error)
        if (result?.error) console.log(`   tick: ${result.error} (retrying)`)
        await new Promise((r) => setTimeout(r, 15_000))
      }
    }
    const swept = getPendingStealthSweeps().find((s) => s.id === record.id)!
    console.log(`   sweep ${txHash} (${swept.sweptAmount} XLM, ${Math.round((Date.now() - record.createdAt) / 1000)}s after import)`)

    // 5. The wallet received exactly the swept amount.
    const after = await walletXlm(rpc, feePayer, wallet)
    const sweptStroops = parseAmountToStroops(swept.sweptAmount!)
    expect(swept.status).toBe('completed')
    expect(after - before).toBe(sweptStroops)
    console.log(`5. wallet XLM ${before} -> ${after} stroops\n\n${[deploy.hash, paid.hash, txHash].map(link).join('\n')}`)
  },
  60 * 60_000,
)
