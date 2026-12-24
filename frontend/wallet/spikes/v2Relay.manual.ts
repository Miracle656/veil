/**
 * @jest-environment node
 */

/**
 * Veil's fee payer for v2 wallets, end to end on testnet (docs/V2_FEE_RELAY.md).
 *
 *   V2_RELAYER_SECRET_KEY=S... npx jest -c jest.spikes.config.js spikes/v2Relay.manual.ts
 *
 * Calls the route in-process, as the browser would, against testnet:
 *   1. creates a v2 wallet through the fee payer. It has keys of its own (a
 *      private account, ADR 0007), so no passkey is needed;
 *   2. a throwaway account sends the wallet 20 XLM;
 *   3. the wallet pays 1 XLM through the fee payer, and its balance goes down
 *      by exactly 1 XLM;
 *   4. the refusals: a payment out of the fee payer's own account, the same
 *      with an authorization borrowing the source, and a wallet payment
 *      without the wallet's signature;
 *   5. the fee payer's balance went down by exactly the two fees it paid.
 *
 * The key comes from the environment and is never printed.
 */

import { Address, Asset, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'
import {
  nobleMlDsa65,
  predictAccountAddress,
  privateAccountKeys,
  privateAccountSigners,
  signPrivateAuthEntry,
  signerToScVal,
} from '@veil/v2'

import { GET, POST } from '@/app/api/v2/relay/route'
import { V2_TESTNET } from '@/lib/v2/config'
import { RELAY_PATH, fetchRelayInfo, submitViaRelay } from '@/lib/v2/relay'
import { prepareCall, submitThrough } from '@/lib/v2/submit'

jest.setTimeout(240_000)

const PASSPHRASE = Networks.TESTNET
const server = new rpc.Server('https://soroban-testnet.stellar.org')
const XLM = Asset.native().contractId(PASSPHRASE)
const addr = (a: string) => new Address(a).toScVal()
const stroops = (xlm: number) => nativeToScVal(BigInt(xlm) * 10_000_000n, { type: 'i128' })
const verifiers = { ed25519Verifier: V2_TESTNET.ed25519Verifier, mldsaVerifier: V2_TESTNET.mldsaVerifier }

/** The route, called in-process the way the page calls it. */
const routeFetch = async (input: string, init?: RequestInit) =>
  init?.method === 'POST' ? POST(new Request(`http://localhost${input}`, init)) : GET()

async function xlmUnits(holder: string): Promise<bigint> {
  const probe = Keypair.random().publicKey()
  const tx = new TransactionBuilder(
    new (await import('@stellar/stellar-sdk')).Account(probe, '0'),
    { fee: BASE_FEE, networkPassphrase: PASSPHRASE },
  )
    .addOperation(Operation.invokeContractFunction({ contract: XLM, function: 'balance', args: [addr(holder)] }))
    .setTimeout(60)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim) || !sim.result) throw new Error(`balance read failed for ${holder}`)
  return BigInt(scValToNative(sim.result.retval))
}

const post = (func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]) =>
  routeFetch(RELAY_PATH, {
    method: 'POST',
    body: JSON.stringify({ func: func.toXDR('base64'), auth: auth.map((a) => a.toXDR('base64')) }),
  })

const transferFunc = (from: string, to: string, xlm: number) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(XLM).toScAddress(),
      functionName: 'transfer',
      args: [addr(from), addr(to), stroops(xlm)],
    }),
  )

it('pays the fees of a new v2 wallet, and nothing else', async () => {
  expect(process.env.V2_RELAYER_SECRET_KEY).toBeTruthy()

  const relay = await fetchRelayInfo(routeFetch)
  expect(relay).not.toBeNull()
  if (!relay) return
  const relayerBefore = await xlmUnits(relay.relayer)

  const friend = Keypair.random()
  expect((await fetch(`https://friendbot.stellar.org/?addr=${friend.publicKey()}`)).ok).toBe(true)

  // 1. A new wallet, created and paid for by Veil.
  const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js')
  const mlDsa = nobleMlDsa65(ml_dsa65)
  const keys = await privateAccountKeys(mlDsa, crypto.getRandomValues(new Uint8Array(32)))
  const signers = privateAccountSigners(verifiers, {
    ed25519PublicKey: keys.ed25519PublicKey,
    quantumPublicKey: keys.quantumPublicKey,
  })
  const wallet = predictAccountAddress({ networkPassphrase: PASSPHRASE, factory: V2_TESTNET.factory, signers })
  const created = await submitViaRelay(
    server,
    PASSPHRASE,
    relay,
    {
      contract: V2_TESTNET.factory,
      fn: 'deploy',
      args: [xdr.ScVal.scvVec(signers.map(signerToScVal)), xdr.ScVal.scvMap([]), nativeToScVal(0, { type: 'u32' })],
    },
    undefined,
    routeFetch,
  )
  expect(created.returnValue && Address.fromScVal(created.returnValue).toString()).toBe(wallet)
  expect(await xlmUnits(wallet)).toBe(0n)

  // 2. A friend sends it 20 XLM, paying that fee themselves.
  await submitThrough(server, PASSPHRASE, friend, {
    contract: XLM,
    fn: 'transfer',
    args: [addr(friend.publicKey()), addr(wallet), stroops(20)],
  })
  expect(await xlmUnits(wallet)).toBe(200_000_000n)

  // 3. The wallet pays 1 XLM; Veil pays the fee.
  const pay = { contract: XLM, fn: 'transfer', args: [addr(wallet), addr(friend.publicKey()), stroops(1)] }
  const paid = await submitViaRelay(
    server,
    PASSPHRASE,
    relay,
    pay,
    async (entry, expiration) =>
      signPrivateAuthEntry(entry, {
        networkPassphrase: PASSPHRASE,
        account: wallet,
        signatureExpirationLedger: expiration,
        verifiers,
        keys,
      }),
    routeFetch,
  )
  expect(await xlmUnits(wallet)).toBe(190_000_000n)

  // 4. What it refuses.
  const fromRelayer = await post(transferFunc(relay.relayer, friend.publicKey(), 100), [])
  expect(fromRelayer.status).toBe(403)
  const borrowed = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        transferFunc(relay.relayer, friend.publicKey(), 100).invokeContract(),
      ),
      subInvocations: [],
    }),
  })
  const withBorrowed = await post(transferFunc(relay.relayer, friend.publicKey(), 100), [borrowed])
  expect(withBorrowed.status).toBe(403)

  const unsigned = await prepareCall(server, PASSPHRASE, relay.relayer, pay)
  const noSignature = await post((unsigned.tx.operations[0] as Operation.InvokeHostFunction).func, unsigned.auth)
  expect(noSignature.status).toBe(422)
  expect(await xlmUnits(wallet)).toBe(190_000_000n)

  // 5. The fee payer paid the two fees and nothing more.
  const relayerAfter = await xlmUnits(relay.relayer)
  const feeUnits = (xlm: number) => BigInt(Math.round(xlm * 1e7))
  expect(relayerBefore - relayerAfter).toBe(feeUnits(created.feeXlm) + feeUnits(paid.feeXlm))

  keys.destroy()
  console.log(
    [
      `fee payer       ${relay.relayer}`,
      `wallet          ${wallet}`,
      `created         ${created.hash}  fee ${created.feeXlm} XLM, paid by Veil`,
      `paid 1 XLM      ${paid.hash}  fee ${paid.feeXlm} XLM, paid by Veil`,
      `wallet balance  20 -> 19 XLM exactly`,
      `refused         payment from the fee payer ${fromRelayer.status}, with a borrowed source signature ${withBorrowed.status}, wallet payment unsigned ${noSignature.status}`,
      `fee payer spent ${Number(relayerBefore - relayerAfter) / 1e7} XLM = the two fees`,
      `unsigned answer ${(await noSignature.json()).error.slice(0, 120)}`,
    ].join('\n'),
  )
})
