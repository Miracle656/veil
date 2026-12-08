/**
 * The v2 wallet preview: the steps of an internal test, on testnet, with the
 * passkey that is really on this phone.
 *
 *   1. checkPasskey         can this passkey derive keys (PRF), one or two per prompt?
 *   2. createMainAccount    passkey + ML-DSA-65, both required
 *   3. payFromMain          one prompt signs with both keys
 *   4. createPrivateAccount per-account Ed25519 + ML-DSA-65
 *   5. payFromPrivate
 *
 * Every transaction is submitted by a throwaway testnet account made for the
 * session, standing in for the shared relayer. Nothing is stored: closing the
 * screen forgets the accounts. Test funds only.
 */

import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  QUANTUM_PRF_SALT,
  deriveQuantumSeedFromPrf,
  nobleMlDsa65,
  passkeySigner,
  predictAccountAddress,
  privateAccountKeys,
  privateAccountPrfSalt,
  privateAccountSigners,
  quantumKeyFromSeed,
  quantumSigner,
  signHybridAuthEntry,
  signPrivateAuthEntry,
  signerToScVal,
  type ExternalSigner,
  type MlDsa65,
} from '@veil/v2';

import { NETWORKS } from '../network';
import { assertWithPrf } from '../passkey';
import { getPasskeyId, getPasskeyPublicKey } from '../walletStore';
import { hexToUint8Array } from '../webauthn';
import { getV2Deployment, type V2Deployment } from './config';
import { submitThrough, type Receipt } from './submit';

const TESTNET = NETWORKS.testnet;
const FUND_XLM = 20;
const PAY_XLM = 1;

export class V2PreviewError extends Error {}

export type PasskeyCheck = {
  /** The passkey can derive keys at all. Without it there is no v2 wallet. */
  prf: boolean;
  /** Two keys in one prompt. Without it, finding accounts again takes more prompts. */
  twoOutputs: boolean;
  promptMs: number;
};

export type AccountResult = { address: string; deploy: Receipt; keygenMs: number };
export type PayResult = { receipt: Receipt; signMs: number; balanceXlm: number };

export type Session = {
  deployment: V2Deployment;
  server: rpc.Server;
  submitter: Keypair;
  credentialId: string;
  passkeyPublicKey: Uint8Array;
  mlDsa: MlDsa65;
  main?: { address: string; quantumPublicKey: Uint8Array };
  privates: Record<number, { address: string; ed25519PublicKey: Uint8Array; quantumPublicKey: Uint8Array }>;
};

const now = () => Date.now();
const xlmContract = () => Asset.native().contractId(TESTNET.networkPassphrase);
const stroops = (xlm: number) => nativeToScVal(BigInt(Math.round(xlm * 1e7)), { type: 'i128' });
const addr = (a: string) => Address.fromString(a).toScVal();

function requirePrf(output: Uint8Array | null): Uint8Array {
  if (!output || output.length < 32) {
    throw new V2PreviewError(
      'This passkey cannot derive keys. The app that stores it (your password manager) does not support that yet, so a quantum-ready wallet cannot be made with it.',
    );
  }
  return output;
}

/** The ML-DSA-65 code is large; load it only when the preview is used. */
async function loadMlDsa(): Promise<MlDsa65> {
  const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js');
  return nobleMlDsa65(ml_dsa65);
}

/** Start a session: the wallet's passkey, and a funded throwaway submitter. */
export async function startSession(): Promise<Session> {
  const deployment = getV2Deployment('testnet');
  if (!deployment) throw new V2PreviewError('The quantum-ready wallet is not deployed on this network.');
  const [credentialId, publicKeyHex] = await Promise.all([getPasskeyId(), getPasskeyPublicKey()]);
  if (!credentialId || !publicKeyHex) {
    throw new V2PreviewError('No passkey on this device. Create or restore a wallet first.');
  }
  const submitter = Keypair.random();
  const funded = await fetch(`${TESTNET.friendbotUrl}/?addr=${submitter.publicKey()}`);
  if (!funded.ok) throw new V2PreviewError('Could not get test funds from Friendbot. Try again in a moment.');
  return {
    deployment,
    server: new rpc.Server(TESTNET.rpcUrl),
    submitter,
    credentialId,
    passkeyPublicKey: hexToUint8Array(publicKeyHex),
    mlDsa: await loadMlDsa(),
    privates: {},
  };
}

/** One prompt asking for two derived keys. Sends nothing to the network. */
export async function checkPasskey(session: Session): Promise<PasskeyCheck> {
  const started = now();
  const assertion = await assertWithPrf(session.credentialId, Keypair.random().rawPublicKey(), {
    first: QUANTUM_PRF_SALT,
    second: privateAccountPrfSalt(0),
  });
  return {
    prf: !!assertion.prfFirst && assertion.prfFirst.length >= 32,
    twoOutputs: !!assertion.prfSecond && assertion.prfSecond.length >= 32,
    promptMs: now() - started,
  };
}

const submit = (session: Session, call: Parameters<typeof submitThrough>[3], sign?: Parameters<typeof submitThrough>[4]) =>
  submitThrough(session.server, TESTNET.networkPassphrase, session.submitter, call, sign);

async function deployAndFund(session: Session, signers: ExternalSigner[]): Promise<{ address: string; deploy: Receipt }> {
  const address = predictAccountAddress({
    networkPassphrase: TESTNET.networkPassphrase,
    factory: session.deployment.factory,
    signers,
  });
  const deploy = await submit(session, {
    contract: session.deployment.factory,
    fn: 'deploy',
    args: [xdr.ScVal.scvVec(signers.map(signerToScVal)), xdr.ScVal.scvMap([]), nativeToScVal(0, { type: 'u32' })],
  });
  if (!deploy.returnValue || Address.fromScVal(deploy.returnValue).toString() !== address) {
    throw new V2PreviewError('The wallet was created at an address this app did not expect. Stop and report this.');
  }
  await submit(session, {
    contract: xlmContract(),
    fn: 'transfer',
    args: [addr(session.submitter.publicKey()), addr(address), stroops(FUND_XLM)],
  });
  return { address, deploy };
}

async function balanceXlm(session: Session, address: string): Promise<number> {
  const account = await session.server.getAccount(session.submitter.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase })
    .addOperation(Operation.invokeContractFunction({ contract: xlmContract(), function: 'balance', args: [addr(address)] }))
    .setTimeout(60)
    .build();
  const sim = await session.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim) || !sim.result) return Number.NaN;
  return Number(scValToNative(sim.result.retval)) / 1e7;
}

const payCall = (session: Session, from: string) => ({
  contract: xlmContract(),
  fn: 'transfer',
  args: [addr(from), addr(session.submitter.publicKey()), stroops(PAY_XLM)],
});

export async function createMainAccount(session: Session): Promise<AccountResult> {
  const assertion = await assertWithPrf(session.credentialId, Keypair.random().rawPublicKey(), { first: QUANTUM_PRF_SALT });
  const started = now();
  const quantum = quantumKeyFromSeed(session.mlDsa, await deriveQuantumSeedFromPrf(requirePrf(assertion.prfFirst)));
  const keygenMs = now() - started;
  const quantumPublicKey = quantum.publicKey;
  quantum.destroy();
  const { address, deploy } = await deployAndFund(session, [
    passkeySigner(session.deployment.webauthnVerifier, session.passkeyPublicKey),
    quantumSigner(session.deployment.mldsaVerifier, quantumPublicKey),
  ]);
  session.main = { address, quantumPublicKey };
  return { address, deploy, keygenMs };
}

/** One prompt: the passkey signs, and the same prompt unlocks the ML-DSA key. */
export async function payFromMain(session: Session): Promise<PayResult> {
  const main = session.main;
  if (!main) throw new V2PreviewError('Create the main account first.');
  let signMs = 0;
  const receipt = await submit(session, payCall(session, main.address), (entry, expiration) =>
    signHybridAuthEntry(entry, {
      networkPassphrase: TESTNET.networkPassphrase,
      account: main.address,
      signatureExpirationLedger: expiration,
      signers: {
        webauthnVerifier: session.deployment.webauthnVerifier,
        mldsaVerifier: session.deployment.mldsaVerifier,
        passkeyPublicKey: session.passkeyPublicKey,
        quantumPublicKey: main.quantumPublicKey,
      },
      sign: async (digest) => {
        const assertion = await assertWithPrf(session.credentialId, digest, { first: QUANTUM_PRF_SALT });
        const started = now();
        const quantum = quantumKeyFromSeed(session.mlDsa, await deriveQuantumSeedFromPrf(requirePrf(assertion.prfFirst)));
        const quantumSignature = quantum.sign(digest);
        quantum.destroy();
        signMs = now() - started;
        return { passkey: assertion, quantumSignature };
      },
    }),
  );
  return { receipt, signMs, balanceXlm: await balanceXlm(session, main.address) };
}

const verifiers = (session: Session) => ({
  ed25519Verifier: session.deployment.ed25519Verifier,
  mldsaVerifier: session.deployment.mldsaVerifier,
});

export async function createPrivateAccount(session: Session, index: number): Promise<AccountResult> {
  const assertion = await assertWithPrf(session.credentialId, Keypair.random().rawPublicKey(), {
    first: privateAccountPrfSalt(index),
  });
  const started = now();
  const keys = await privateAccountKeys(session.mlDsa, requirePrf(assertion.prfFirst));
  const keygenMs = now() - started;
  const publicKeys = { ed25519PublicKey: keys.ed25519PublicKey, quantumPublicKey: keys.quantumPublicKey };
  keys.destroy();
  const { address, deploy } = await deployAndFund(session, privateAccountSigners(verifiers(session), publicKeys));
  session.privates[index] = { address, ...publicKeys };
  return { address, deploy, keygenMs };
}

export async function payFromPrivate(session: Session, index: number): Promise<PayResult> {
  const account = session.privates[index];
  if (!account) throw new V2PreviewError('Create the private account first.');
  let signMs = 0;
  const receipt = await submit(session, payCall(session, account.address), async (entry, expiration) => {
    const assertion = await assertWithPrf(session.credentialId, Keypair.random().rawPublicKey(), {
      first: privateAccountPrfSalt(index),
    });
    const started = now();
    const keys = await privateAccountKeys(session.mlDsa, requirePrf(assertion.prfFirst));
    const signed = signPrivateAuthEntry(entry, {
      networkPassphrase: TESTNET.networkPassphrase,
      account: account.address,
      signatureExpirationLedger: expiration,
      verifiers: verifiers(session),
      keys,
    });
    keys.destroy();
    signMs = now() - started;
    return signed;
  });
  return { receipt, signMs, balanceXlm: await balanceXlm(session, account.address) };
}

/** What the ledger stores for two accounts: true when they share nothing. */
export function shareNothing(session: Session, index: number): boolean {
  const main = session.main;
  const priv = session.privates[index];
  if (!main || !priv) return false;
  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
  const a = [hex(session.passkeyPublicKey), hex(main.quantumPublicKey)];
  const b = [hex(priv.ed25519PublicKey), hex(priv.quantumPublicKey)];
  return main.address !== priv.address && a.every((x) => !b.includes(x));
}
