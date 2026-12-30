/**
 * The v2 wallet test: every new piece, on testnet, with a real passkey in this
 * browser.
 *
 *   1. checkPasskey          can this passkey derive keys (PRF), one or two per prompt?
 *   2. createMainAccount     passkey + ML-DSA-65, both required
 *   3. payFromMain           one prompt signs with both keys
 *   4. grantAllowance        a helper key may send up to a limit per day
 *   5. useAllowance          the helper pays with no prompt; over the limit is refused
 *   6. revokeAllowance       the owner takes it away; the helper can no longer pay
 *   7. createPrivateAccount  an account with keys of its own
 *   8. payFromPrivate
 *
 * When the server offers Veil's fee payer (app/api/v2/relay), it pays the fee
 * for every wallet transaction, so the wallets never spend XLM on fees.
 * Otherwise a throwaway testnet account made for the session pays them. That
 * account always sends each new wallet its test XLM and receives its
 * payments. Nothing is stored: closing the page forgets the accounts. Test
 * funds only.
 *
 * /agent-limits runs on the same session (./agentLimits.ts).
 */
import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import {
  LEDGERS_PER_DAY,
  QUANTUM_PRF_SALT,
  allowanceGrantArgs,
  deriveQuantumSeedFromPrf,
  ed25519Signer,
  nobleMlDsa65,
  passkeySigner,
  predictAccountAddress,
  privateAccountKeys,
  privateAccountPrfSalt,
  privateAccountSigners,
  quantumKeyFromSeed,
  quantumSigner,
  signAllowanceAuthEntry,
  signHybridAuthEntry,
  signPrivateAuthEntry,
  signerToScVal,
  type ExternalSigner,
  type MlDsa65,
} from '@veil/v2'

import { NETWORKS } from '@/lib/network'
import { V2_TESTNET, type V2Deployment } from './config'
import { assertWithPrf, type TestPasskey } from './passkey'
import { fetchRelayInfo, submitViaRelay, type RelayInfo } from './relay'
import { submitThrough, withAnswerLimit, type AuthSigner, type Call, type Receipt } from './submit'
import { whenFree } from '../rpcAsk'

export const PASSPHRASE = Networks.TESTNET
/** The test XLM each new wallet gets. */
export const FUND_XLM = 20
const PAY_XLM = 1
/** The helper's budget per day. One payment of PAY_XLM fits; a second does not. */
export const ALLOWANCE_XLM = 1.5

export class V2TestError extends Error {}
/** The passkey signs, but gives no key to derive the wallet's second one from: it has no PRF. */
export class NoPrfError extends V2TestError {}

export type PasskeyCheck = { prf: boolean; twoOutputs: boolean; promptMs: number }
export type AccountResult = { address: string; deploy: Receipt; keygenMs: number }
export type PayResult = {
  receipt: Receipt
  signMs: number
  balanceXlm: number
  /** How much the wallet's balance went down. The 1 XLM sent, if the wallet paid no fee. */
  spentXlm: number
}
export type AllowanceUse = { receipt: Receipt; overLimitRefused: boolean; selfGrantRefused: boolean }
export type Revocation = { receipt: Receipt; helperRefusedAfter: boolean }

export type Session = {
  deployment: V2Deployment
  server: rpc.Server
  /** Sends each new wallet its test XLM and receives its payments. */
  submitter: Keypair
  /** Veil's fee payer, when this server offers one. */
  relay: RelayInfo | null
  passkey: TestPasskey
  mlDsa: MlDsa65
  main?: { address: string; quantumPublicKey: Uint8Array }
  /** `paid` and `removed`: what of its two steps went through, so that trying again goes on from there. */
  allowance?: { helper: Keypair; ruleId: number; paid?: Receipt; removed?: Receipt }
  privates: Record<number, { address: string; ed25519PublicKey: Uint8Array; quantumPublicKey: Uint8Array }>
}

const now = () => performance.now()
export const xlmContract = () => Asset.native().contractId(PASSPHRASE)
export const stroops = (xlm: number) => BigInt(Math.round(xlm * 1e7))
export const toXlm = (units: bigint) => Number(units) / 1e7
const amount = (xlm: number) => nativeToScVal(stroops(xlm), { type: 'i128' })
export const addr = (a: string) => Address.fromString(a).toScVal()
const randomChallenge = () => crypto.getRandomValues(new Uint8Array(32))

function requirePrf(output: Uint8Array | null): Uint8Array {
  if (!output || output.length < 32) {
    throw new NoPrfError(
      'This passkey cannot derive keys. The browser or password manager that stores it does not support that yet, so a quantum-ready wallet cannot be made with it.',
    )
  }
  return output
}

/** The ML-DSA-65 code is large; it is loaded only when the test runs. */
async function loadMlDsa(): Promise<MlDsa65> {
  const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js')
  return nobleMlDsa65(ml_dsa65)
}

/** Start a session: the passkey to test with, and a funded throwaway submitter. */
export async function startSession(passkey: TestPasskey): Promise<Session> {
  const testnet = NETWORKS.testnet
  if (testnet.networkPassphrase !== PASSPHRASE) throw new V2TestError('This test only runs on testnet.')
  const submitter = Keypair.random()
  const [funded, relay] = await Promise.all([
    fetch(`https://friendbot.stellar.org/?addr=${submitter.publicKey()}`),
    fetchRelayInfo(),
  ])
  if (!funded.ok) throw new V2TestError('Could not get test funds from Friendbot. Try again in a moment.')
  return {
    deployment: V2_TESTNET,
    server: withAnswerLimit(new rpc.Server(testnet.rpcUrl, { allowHttp: testnet.rpcUrl.startsWith('http://') })),
    submitter,
    relay,
    passkey,
    mlDsa: await loadMlDsa(),
    privates: {},
  }
}

/** One prompt asking for two derived keys. Sends nothing to the network. */
export async function checkPasskey(session: Session): Promise<PasskeyCheck> {
  const started = now()
  const assertion = await assertWithPrf(session.passkey.credentialId, randomChallenge(), {
    first: QUANTUM_PRF_SALT,
    second: privateAccountPrfSalt(0),
  })
  return {
    prf: !!assertion.prfFirst && assertion.prfFirst.length >= 32,
    twoOutputs: !!assertion.prfSecond && assertion.prfSecond.length >= 32,
    promptMs: Math.round(now() - started),
  }
}

/** A wallet transaction: Veil pays the fee when it offers to, else the test account. */
export const submit = (session: Session, call: Call, sign?: AuthSigner) =>
  session.relay
    ? submitViaRelay(session.server, PASSPHRASE, session.relay, call, sign)
    : submitThrough(session.server, PASSPHRASE, session.submitter, call, sign)

async function refused(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    return false
  } catch (error: unknown) {
    // Only a contract's own error is a refusal. A network that did not answer says nothing about the wallet.
    if (error instanceof Error && /Error\(Contract, #\d+\)/.test(error.message)) return true
    throw error
  }
}

async function deployAndFund(session: Session, signers: ExternalSigner[]): Promise<{ address: string; deploy: Receipt }> {
  // Part of the address. With a new one each time, the same passkey never asks for a wallet that is there already.
  const salt = crypto.getRandomValues(new Uint32Array(1))[0]
  const address = predictAccountAddress({ networkPassphrase: PASSPHRASE, factory: session.deployment.factory, signers, salt })
  const deploy = await submit(session, {
    contract: session.deployment.factory,
    fn: 'deploy',
    args: [xdr.ScVal.scvVec(signers.map(signerToScVal)), xdr.ScVal.scvMap([]), nativeToScVal(salt, { type: 'u32' })],
  })
  if (!deploy.returnValue || Address.fromScVal(deploy.returnValue).toString() !== address) {
    throw new V2TestError('The wallet was created at an address this page did not expect. Stop and report this.')
  }
  // The test account sends the new wallet its test XLM, and pays that fee itself.
  await submitThrough(session.server, PASSPHRASE, session.submitter, {
    contract: xlmContract(),
    fn: 'transfer',
    args: [addr(session.submitter.publicKey()), addr(address), amount(FUND_XLM)],
  })
  return { address, deploy }
}

export async function balanceUnits(session: Session, address: string): Promise<bigint | null> {
  const account = await session.server.getAccount(session.submitter.publicKey())
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: xlmContract(), function: 'balance', args: [addr(address)] }))
    .setTimeout(60)
    .build()
  const sim = await whenFree(() => session.server.simulateTransaction(tx))
  if (rpc.Api.isSimulationError(sim) || !sim.result) return null
  return BigInt(scValToNative(sim.result.retval))
}

/** Pay PAY_XLM from `from`, and measure exactly how much its balance went down. */
async function payMeasured(session: Session, from: string, sign: AuthSigner) {
  const before = await balanceUnits(session, from)
  const receipt = await submit(session, payCall(session, from), sign)
  const after = await balanceUnits(session, from)
  const spentXlm = before === null || after === null ? Number.NaN : toXlm(before - after)
  return { receipt, balanceXlm: after === null ? Number.NaN : toXlm(after), spentXlm }
}

const payCall = (session: Session, from: string, xlm = PAY_XLM): Call => ({
  contract: xlmContract(),
  fn: 'transfer',
  args: [addr(from), addr(session.submitter.publicKey()), amount(xlm)],
})

export async function createMainAccount(session: Session): Promise<AccountResult> {
  const assertion = await assertWithPrf(session.passkey.credentialId, randomChallenge(), { first: QUANTUM_PRF_SALT })
  const started = now()
  const quantum = quantumKeyFromSeed(session.mlDsa, await deriveQuantumSeedFromPrf(requirePrf(assertion.prfFirst)))
  const keygenMs = Math.round(now() - started)
  const quantumPublicKey = quantum.publicKey
  quantum.destroy()
  const { address, deploy } = await deployAndFund(session, [
    passkeySigner(session.deployment.webauthnVerifier, session.passkey.publicKey),
    quantumSigner(session.deployment.mldsaVerifier, quantumPublicKey),
  ])
  session.main = { address, quantumPublicKey }
  return { address, deploy, keygenMs }
}

/**
 * The owner's signature: one prompt in which the passkey signs and the same
 * prompt unlocks the ML-DSA key. `timing.signMs` is the time spent on the
 * post-quantum part alone.
 */
export function ownerSigner(session: Session, timing: { signMs: number } = { signMs: 0 }): AuthSigner {
  const main = session.main
  if (!main) throw new V2TestError('Create the main account first.')
  return (entry, expiration) =>
    signHybridAuthEntry(entry, {
      networkPassphrase: PASSPHRASE,
      account: main.address,
      signatureExpirationLedger: expiration,
      signers: {
        webauthnVerifier: session.deployment.webauthnVerifier,
        mldsaVerifier: session.deployment.mldsaVerifier,
        passkeyPublicKey: session.passkey.publicKey,
        quantumPublicKey: main.quantumPublicKey,
      },
      sign: async (digest) => {
        const assertion = await assertWithPrf(session.passkey.credentialId, digest, { first: QUANTUM_PRF_SALT })
        const started = now()
        const quantum = quantumKeyFromSeed(session.mlDsa, await deriveQuantumSeedFromPrf(requirePrf(assertion.prfFirst)))
        const quantumSignature = quantum.sign(digest)
        quantum.destroy()
        timing.signMs = Math.round(now() - started)
        return { passkey: assertion, quantumSignature }
      },
    })
}

export async function payFromMain(session: Session): Promise<PayResult> {
  const main = session.main
  if (!main) throw new V2TestError('Create the main account first.')
  const timing = { signMs: 0 }
  const paid = await payMeasured(session, main.address, ownerSigner(session, timing))
  return { ...paid, signMs: timing.signMs }
}

// ---- Allowance: a helper key with a daily limit (ADR 0008) ----

export const helperSigner = (session: Session, helper: Keypair) =>
  ed25519Signer(session.deployment.ed25519Verifier, new Uint8Array(helper.rawPublicKey()))

function grantArgs(session: Session, helper: Keypair): xdr.ScVal[] {
  return allowanceGrantArgs({
    token: xlmContract(),
    signer: helperSigner(session, helper),
    policy: session.deployment.spendingLimitPolicy,
    limit: stroops(ALLOWANCE_XLM),
    periodLedgers: LEDGERS_PER_DAY,
    name: 'helper',
  })
}

/** One owner prompt: a fresh helper key may send up to ALLOWANCE_XLM a day. */
export async function grantAllowance(session: Session): Promise<Receipt> {
  const main = session.main
  if (!main) throw new V2TestError('Create the main account first.')
  const helper = Keypair.random()
  const receipt = await submit(
    session,
    { contract: main.address, fn: 'add_context_rule', args: grantArgs(session, helper) },
    ownerSigner(session, { signMs: 0 }),
  )
  if (!receipt.returnValue) throw new V2TestError('The wallet did not say which rule it added.')
  session.allowance = { helper, ruleId: (scValToNative(receipt.returnValue) as { id: number }).id }
  return receipt
}

export function helperAuth(session: Session): AuthSigner {
  const { main, allowance } = session
  if (!main || !allowance) throw new V2TestError('Grant the allowance first.')
  return (entry, expiration) =>
    signAllowanceAuthEntry(entry, {
      networkPassphrase: PASSPHRASE,
      account: main.address,
      signatureExpirationLedger: expiration,
      ruleId: allowance.ruleId,
      signer: helperSigner(session, allowance.helper),
      sign: (digest) => new Uint8Array(allowance.helper.sign(Buffer.from(digest))),
    })
}

/**
 * No prompt at all: the helper pays inside its limit. Then two things that
 * must fail: a second payment that would pass the limit, and the helper
 * trying to give itself another rule.
 */
export async function useAllowance(session: Session): Promise<AllowanceUse> {
  const { main, allowance } = session
  if (!main || !allowance) throw new V2TestError('Grant the allowance first.')
  const sign = helperAuth(session)
  const receipt = (allowance.paid ??= await submit(session, payCall(session, main.address), sign))
  const overLimitRefused = await refused(() => submit(session, payCall(session, main.address), sign))
  const selfGrantRefused = await refused(() =>
    submit(session, { contract: main.address, fn: 'add_context_rule', args: grantArgs(session, Keypair.random()) }, sign),
  )
  return { receipt, overLimitRefused, selfGrantRefused }
}

/** One owner prompt removes the rule; afterwards the helper cannot pay at all. */
export async function revokeAllowance(session: Session): Promise<Revocation> {
  const { main, allowance } = session
  if (!main || !allowance) throw new V2TestError('Grant the allowance first.')
  const sign = helperAuth(session)
  const receipt = (allowance.removed ??= await submit(
    session,
    { contract: main.address, fn: 'remove_context_rule', args: [nativeToScVal(allowance.ruleId, { type: 'u32' })] },
    ownerSigner(session, { signMs: 0 }),
  ))
  const helperRefusedAfter = await refused(() => submit(session, payCall(session, main.address, 0.1), sign))
  session.allowance = undefined
  return { receipt, helperRefusedAfter }
}

// ---- Private account (ADR 0007) ----

const verifiers = (session: Session) => ({
  ed25519Verifier: session.deployment.ed25519Verifier,
  mldsaVerifier: session.deployment.mldsaVerifier,
})

export async function createPrivateAccount(session: Session, index: number): Promise<AccountResult> {
  const assertion = await assertWithPrf(session.passkey.credentialId, randomChallenge(), {
    first: privateAccountPrfSalt(index),
  })
  const started = now()
  const keys = await privateAccountKeys(session.mlDsa, requirePrf(assertion.prfFirst))
  const keygenMs = Math.round(now() - started)
  const publicKeys = { ed25519PublicKey: keys.ed25519PublicKey, quantumPublicKey: keys.quantumPublicKey }
  keys.destroy()
  const { address, deploy } = await deployAndFund(session, privateAccountSigners(verifiers(session), publicKeys))
  session.privates[index] = { address, ...publicKeys }
  return { address, deploy, keygenMs }
}

export async function payFromPrivate(session: Session, index: number): Promise<PayResult> {
  const account = session.privates[index]
  if (!account) throw new V2TestError('Create the private account first.')
  let signMs = 0
  const paid = await payMeasured(session, account.address, async (entry, expiration) => {
    const assertion = await assertWithPrf(session.passkey.credentialId, randomChallenge(), {
      first: privateAccountPrfSalt(index),
    })
    const started = now()
    const keys = await privateAccountKeys(session.mlDsa, requirePrf(assertion.prfFirst))
    const signed = signPrivateAuthEntry(entry, {
      networkPassphrase: PASSPHRASE,
      account: account.address,
      signatureExpirationLedger: expiration,
      verifiers: verifiers(session),
      keys,
    })
    keys.destroy()
    signMs = Math.round(now() - started)
    return signed
  })
  return { ...paid, signMs }
}

/** What the ledger stores for the two accounts: true when they share nothing. */
export function shareNothing(session: Session, index: number): boolean {
  const main = session.main
  const priv = session.privates[index]
  if (!main || !priv) return false
  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
  const a = [hex(session.passkey.publicKey), hex(main.quantumPublicKey)]
  const b = [hex(priv.ed25519PublicKey), hex(priv.quantumPublicKey)]
  return main.address !== priv.address && a.every((x) => !b.includes(x))
}
