/**
 * @jest-environment node
 */

/**
 * A deposit from Base Sepolia into a Stellar wallet, end to end on testnets
 * (docs/CCTP_DEPOSIT.md).
 *
 *   CCTP_RELAYER_SECRET_KEY=S... CCTP_EVM_KEY_FILE=~/.config/veil-testnet/base-sepolia-test-key.json \
 *     npx jest -c jest.spikes.config.js spikes/cctpDeposit.manual.ts
 *
 * Optional: CCTP_RECIPIENT (a Stellar G, M or C address; a v2 test wallet by
 * default), CCTP_AMOUNT (USDC, 1 by default), CCTP_STANDARD=1 for a Standard
 * transfer instead of Fast.
 *
 * What the page does, with a test key standing in for the person's EVM wallet:
 *   1. approve Circle's token messenger, then burn with the forwarder's hook,
 *      both signed here (the wallet app never holds an EVM key);
 *   2. ask the delivery route, in-process, until Circle has attested and Veil
 *      has delivered on Stellar;
 *   3. check the recipient's USDC on Stellar went up by exactly the amount
 *      less Circle's fee, and that asking again answers already-delivered.
 *
 * Needs Base Sepolia USDC and a little Base Sepolia ETH at the key's address.
 * Keys come from the environment and a 0600 file, and are never printed.
 */

import { Account, Address, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, rpc, scValToNative } from '@stellar/stellar-sdk'

import { GET, POST } from '@/app/api/cctp/deliver/route'
import {
  BASE_SEPOLIA,
  CCTP_STELLAR_TESTNET,
  depositBurn,
  encodeAllowance,
  encodeApprove,
  encodeBalanceOf,
  encodeDepositForBurnWithHook,
  fastMaxFee,
  parseUsdc,
} from '@/lib/cctp'
import { waitForDelivery } from '@/lib/cctpDeposit'

import { evm, loadKey, send } from './evmSigner'

jest.setTimeout(45 * 60_000)

const RECIPIENT = process.env.CCTP_RECIPIENT ?? 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const AMOUNT = parseUsdc(process.env.CCTP_AMOUNT ?? '1')!
const FAST = process.env.CCTP_STANDARD !== '1'

const evmUint = async (to: string, data: string) => BigInt(await evm<string>('eth_call', [{ to, data }, 'latest']))

// ---- Stellar ----

const server = new rpc.Server('https://soroban-testnet.stellar.org')
async function usdcOnStellar(holder: string): Promise<bigint> {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: CCTP_STELLAR_TESTNET.usdc, function: 'balance', args: [new Address(holder).toScVal()] }))
    .setTimeout(60)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) return 0n
  return BigInt(scValToNative(sim.result.retval))
}

/** The route, called in-process the way the page calls it. */
const routeFetch = async (input: string, init?: RequestInit) =>
  init?.method === 'POST' ? POST(new Request(`http://localhost${input}`, init)) : GET(new Request('http://localhost/api/cctp/deliver'))

describe('a deposit from Base Sepolia, live', () => {
  it('burns on Base Sepolia and arrives on Stellar, less only Circle’s fee, with Veil paying the Stellar fee', async () => {
    const key = loadKey(process.env.CCTP_EVM_KEY_FILE)
    const [usdc, eth] = await Promise.all([
      evmUint(BASE_SEPOLIA.usdc, encodeBalanceOf(key.address)),
      evm<string>('eth_getBalance', [key.address, 'latest']).then(BigInt),
    ])
    console.log(`Base Sepolia ${key.address}: ${usdc} USDC units, ${eth} wei`)
    if (usdc < AMOUNT || eth === 0n) throw new Error(`Fund ${key.address} with Base Sepolia USDC and a little ETH first.`)

    const info = await (await GET(new Request('http://localhost/api/cctp/deliver'))).json()
    const feeBps = info.sources.find((s: { domain: number }) => s.domain === BASE_SEPOLIA.domain)?.fastFeeBps ?? null
    const fast = FAST && feeBps !== null ? { maxFee: fastMaxFee(AMOUNT, feeBps) } : null
    const before = await usdcOnStellar(RECIPIENT)
    console.log(`sending ${AMOUNT} units to ${RECIPIENT}, ${fast ? `Fast, max fee ${fast.maxFee}` : 'Standard'}; it holds ${before} on Stellar`)

    if ((await evmUint(BASE_SEPOLIA.usdc, encodeAllowance(key.address, BASE_SEPOLIA.tokenMessenger))) < AMOUNT) {
      console.log('approve:', await send(key, BASE_SEPOLIA.usdc, encodeApprove(BASE_SEPOLIA.tokenMessenger, AMOUNT)))
    }
    const burned = Date.now()
    const burn = await send(key, BASE_SEPOLIA.tokenMessenger, encodeDepositForBurnWithHook(depositBurn(BASE_SEPOLIA, RECIPIENT, AMOUNT, fast)))
    console.log('burn:', burn)

    const transfer = { domain: BASE_SEPOLIA.domain, hash: burn }
    const done = await waitForDelivery(RECIPIENT, transfer, (d) => console.log('waiting:', d), { fetchImpl: routeFetch, intervalMs: 3000 })
    console.log(`after ${Math.round((Date.now() - burned) / 1000)} s:`, JSON.stringify(done))
    if (done?.status !== 'delivered') throw new Error('It was not delivered.')
    expect(done.recipient).toBe(RECIPIENT)

    const after = await usdcOnStellar(RECIPIENT)
    console.log(`it holds ${after} on Stellar, up ${after - before}`)
    expect(Number(after - before) / 10_000_000).toBe(Number(done.amount))
    expect(after - before).toBeLessThanOrEqual(AMOUNT * 10n)
    expect(after - before).toBeGreaterThanOrEqual((AMOUNT - (fast?.maxFee ?? 0n)) * 10n)

    const again = await waitForDelivery(RECIPIENT, transfer, () => undefined, { fetchImpl: routeFetch })
    expect(again?.status).toBe('already-delivered')
  })
})
