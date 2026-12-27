import { rejectionFromResult } from './networkErrors';
import { errorMessage } from './errorMessage';
import './polyfills';
import { assertRoundTrips, simulationErrorMessage } from './simulationError';

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Operation,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
  Horizon,
} from '@stellar/stellar-sdk';
import { Core } from '@walletconnect/core';
import { getSdkError } from '@walletconnect/utils';
import { WalletKit, type IWalletKit } from '@reown/walletkit';
import { Buffer } from 'buffer';
import * as Crypto from 'expo-crypto';

import { assertEntryAuthorized, hostFunctionCalls } from '@veil/authguard';

import { readAuthEntries } from '../shared/lib/connectInvoke';
import { checkFee } from '../shared/lib/fees';
import { getAssetIssuer } from './assets';
import { assertFeePayerCanCoverFee } from './feePayerCheck';
import { getNetwork } from './network';
import { inclusionFee } from './fees';
import { SEND_LIMIT_MS, sequenceUsed, withTimeLimit } from '../shared/lib/txUnconfirmed';
import { applyTxDeadline } from '../shared/lib/txValidity';
import {
  PASSKEY_CANCELLED_MESSAGE,
  PasskeyCeremonyError,
  isPasskeyCancellation,
} from './passkeyOutcome';
import {
  WALLET_CONNECT_EVENTS,
  WALLET_CONNECT_METHODS,
  buildWcError,
  buildWcResult,
  extractRequestXdr,
  getChainId as computeChainId,
  isUserRejection,
  normalizeWalletConnectUri,
  parseWalletConnectRequest,
  parseWalletConnectSession,
  signsSomething,
} from './walletConnectHelpers';
import { describeApproved, describeTransactionXdr, digestOf, neverForAnApp, type RequestDetails } from './transactionRequestDetails';
import { getSignerSecret, getWalletAddress } from './walletStore';

export type {
  WalletConnectPeer,
  WalletConnectProposal,
  WalletConnectRequest,
  WalletConnectSession,
} from './walletConnectHelpers';

import type {
  WalletConnectProposal,
  WalletConnectRequest,
  WalletConnectSession,
} from './walletConnectHelpers';

/**
 * WalletConnect v2 integration for the mobile wallet.
 *
 * Ported from `frontend/wallet/lib/walletConnect.ts`. The signing pipeline is
 * unchanged; what differs is the runtime plumbing:
 *
 * - `@walletconnect/react-native-compat` and friends are loaded via
 *   `./polyfills` before anything else in this module.
 * - Session snapshots persist to `AsyncStorage` instead of `sessionStorage`.
 * - Hashing goes through `expo-crypto`, since Hermes has no `crypto.subtle`.
 * - The passkey assertion is supplied by a registered signer rather than by
 *   calling `navigator.credentials` directly, so this module stays free of any
 *   particular passkey implementation.
 * - Incoming requests are held in a subscribable queue instead of dispatched as
 *   DOM events, so a modal that mounts after the request still sees it.
 */

/** AsyncStorage key holding negotiated WalletConnect sessions. Wallet-derived: cleared on reset. */
export const WALLETCONNECT_SESSIONS_KEY = 'veil_walletconnect_sessions';

/** Assertion produced by the device passkey over a Soroban auth-entry hash. */
export type WebAuthnSignature = {
  publicKey: Uint8Array;
  authData: Uint8Array;
  clientDataJSON: Uint8Array;
  signature: Uint8Array;
};

/**
 * Signs one Soroban authorization-entry payload hash with the user's passkey.
 * Return null to signal that the user declined the prompt.
 */
export type AuthEntrySigner = (payloadHash: Uint8Array) => Promise<WebAuthnSignature | null>;

type SessionListener = (sessions: WalletConnectSession[]) => void;
type ProposalListener = (proposal: WalletConnectProposal | null) => void;
type RequestListener = (requests: WalletConnectRequest[]) => void;

let _client: IWalletKit | null = null;
let _clientPromise: Promise<IWalletKit> | null = null;
let _sessions: WalletConnectSession[] = [];
let _pendingProposal: WalletConnectProposal | null = null;
let _pendingRequests: WalletConnectRequest[] = [];
let _authEntrySigner: AuthEntrySigner | null = null;

const sessionListeners = new Set<SessionListener>();
const proposalListeners = new Set<ProposalListener>();
const requestListeners = new Set<RequestListener>();

// ── Passkey signer injection ──────────────────────────────────────────────────

/**
 * Register the passkey signer used to authorise dApp requests. Returns an
 * unregister function. Without a registered signer, signing requests fail with
 * a clear error rather than silently doing nothing.
 */
export function registerAuthEntrySigner(signer: AuthEntrySigner): () => void {
  _authEntrySigner = signer;
  return () => {
    if (_authEntrySigner === signer) _authEntrySigner = null;
  };
}

export function hasAuthEntrySigner(): boolean {
  return _authEntrySigner !== null;
}

// ── State plumbing ────────────────────────────────────────────────────────────

function notifySessions(): void {
  const snapshot = [..._sessions];
  for (const listener of sessionListeners) listener(snapshot);
}

function notifyProposal(): void {
  for (const listener of proposalListeners) listener(_pendingProposal);
}

function notifyRequests(): void {
  const snapshot = [..._pendingRequests];
  for (const listener of requestListeners) listener(snapshot);
}

function getChainId(): string {
  return computeChainId(getNetwork().name);
}

async function loadStoredSessions(): Promise<WalletConnectSession[]> {
  try {
    const raw = await AsyncStorage.getItem(WALLETCONNECT_SESSIONS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WalletConnectSession[]) : [];
  } catch {
    return [];
  }
}

async function persistSessions(sessions: WalletConnectSession[]): Promise<void> {
  try {
    await AsyncStorage.setItem(WALLETCONNECT_SESSIONS_KEY, JSON.stringify(sessions));
  } catch (error) {
    console.warn('[walletConnect] failed to persist sessions', error);
  }
}

async function syncSessionsFromClient(client: IWalletKit): Promise<void> {
  const fallbackChainId = getChainId();
  _sessions = Object.values(client.getActiveSessions()).map((session) =>
    parseWalletConnectSession(session, fallbackChainId)
  );
  notifySessions();
  await persistSessions(_sessions);
}

function removePendingRequest(id: number, topic: string): void {
  const next = _pendingRequests.filter(
    (request) => !(request.id === id && request.topic === topic)
  );
  if (next.length === _pendingRequests.length) return;
  _pendingRequests = next;
  notifyRequests();
}

// ── Crypto helpers ────────────────────────────────────────────────────────────

/**
 * Hermes has no `crypto.subtle`, so hashing goes through `expo-crypto`, which
 * only accepts views backed by a plain `ArrayBuffer`.
 */
async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, data);
  return new Uint8Array(digest);
}

async function getFeePayerKeypair(): Promise<Keypair> {
  const secret = await getSignerSecret();
  if (!secret) {
    throw new Error('No fee-payer signer secret found on this device.');
  }
  return Keypair.fromSecret(secret);
}

function getRpcServer(): SorobanRpc.Server {
  return new SorobanRpc.Server(getNetwork().rpcUrl);
}

/**
 * Read the wallet contract's replay nonce. Returns null for contracts that do
 * not expose `get_nonce`, in which case the signature vector omits it.
 */
async function getWalletNonce(
  rpc: SorobanRpc.Server,
  contractAddress: string,
  networkPassphrase: string,
  sourceAccountId?: string,
): Promise<bigint | null> {
  try {
    // Simulate from a REAL account when one is known: some mainnet RPC
    // providers reject simulations sourced from non-existent accounts, which
    // made this probe fail deterministically (SDF's testnet RPC tolerates it).
    const probeSource = new Account(sourceAccountId ?? Keypair.random().publicKey(), '0');
    const probeTx = new TransactionBuilder(probeSource, {
      fee: inclusionFee(),
      networkPassphrase,
    })
      .addOperation(new Contract(contractAddress).call('get_nonce'))
      .setTimeout(30)
      .build();

    // Returning null means "legacy wallet without get_nonce → omit the nonce
    // from the signature vec". A TRANSIENT failure must never take that branch:
    // the contract then rejects the 4-element vec as InvalidSignatureFormat
    // (#2) — which is exactly what happened on the first mainnet spend, right
    // after the fresh deploy. Retry, and only treat a definitive
    // missing-function error as legacy.
    let lastError = '';
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const sim = await rpc.simulateTransaction(probeTx);
        if (!SorobanRpc.Api.isSimulationError(sim)) {
          const result = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result;
          if (!result?.retval) return 0n; // successful call, no value → fresh wallet
          return scValToNative(result.retval) as bigint;
        }
        lastError = sim.error;
        if (/MissingValue|not found|does not exist|no such|UnexpectedType|Symbol/i.test(lastError)) {
          return null; // genuinely no get_nonce → legacy signature format
        }
      } catch (err) {
        // Network-level flake (mobile data drops calls mid-burst) — retry too.
        lastError = errorMessage(err);
      }
      await new Promise((r) => setTimeout(r, 700));
    }
    throw new Error(`Could not read the wallet nonce (needed to sign) after retries: ${lastError.slice(0, 140)}`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Could not read the wallet nonce')) throw err;
    throw new Error('Could not reach the network to read the wallet nonce. Check your connection and try again.');
  }
}

// ── Signing ───────────────────────────────────────────────────────────────────

async function signAuthEntry(payloadHash: Uint8Array): Promise<WebAuthnSignature | null> {
  if (!_authEntrySigner) {
    throw new Error('No passkey signer registered. Unlock the wallet and try again.');
  }
  return _authEntrySigner(payloadHash);
}

/**
 * Build the payload the wallet contract's `__check_auth` expects and attach the
 * resulting credential to one authorization entry, in place.
 *
 * This is the *only* place that composes a passkey signature vector. The
 * transaction path and the standalone `signAuthEntry` path both call it, because
 * a second implementation of the preimage is how a wallet ends up with a
 * signature that verifies on one path and not the other.
 *
 * Returns false when the entry carries no address credential — a caller-supplied
 * or contract-group credential is not ours to sign.
 */
async function attachPasskeyCredential(
  entry: xdr.SorobanAuthorizationEntry,
  options: {
    rpc: SorobanRpc.Server;
    networkPassphrase: string;
    networkId: Uint8Array<ArrayBuffer>;
    validUntilLedger: number;
    probeSource: string;
  }
): Promise<boolean> {
  const { rpc, networkPassphrase, networkId, validUntilLedger, probeSource } = options;
  const credentials = entry.credentials();
  if (credentials.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) {
    return false;
  }

  const addressCredentials = credentials.address();
  const contractAddress = Address.fromScAddress(addressCredentials.address()).toString();
  const currentNonce = await getWalletNonce(rpc, contractAddress, networkPassphrase, probeSource);

  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: Buffer.from(networkId),
      nonce: addressCredentials.nonce(),
      invocation: entry.rootInvocation(),
      signatureExpirationLedger: validUntilLedger,
    })
  );
  const payloadHash = await sha256(new Uint8Array(preimage.toXDR()));

  const webAuthnSig = await signAuthEntry(payloadHash);
  if (!webAuthnSig) {
    // The contract path signs inside the ceremony, so a dismissed sheet must
    // still arrive as a cancellation rather than a generic rejection: the
    // WalletConnect handler maps isPasskeyCancellation to USER_REJECTED, and
    // the dApp bridge maps it to DappRequestRejected. A bare Error reaches
    // neither, and the spend screen shows a failure for a user who simply
    // changed their mind.
    throw new PasskeyCeremonyError('cancelled', PASSKEY_CANCELLED_MESSAGE);
  }

  const sigElements = [
    nativeToScVal(webAuthnSig.publicKey, { type: 'bytes' }),
    nativeToScVal(webAuthnSig.authData, { type: 'bytes' }),
    nativeToScVal(webAuthnSig.clientDataJSON, { type: 'bytes' }),
    nativeToScVal(webAuthnSig.signature, { type: 'bytes' }),
  ];
  if (currentNonce !== null) {
    sigElements.push(nativeToScVal(currentNonce, { type: 'u64' }));
  }

  entry.credentials(
    xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: addressCredentials.address(),
        nonce: addressCredentials.nonce(),
        signatureExpirationLedger: validUntilLedger,
        signature: xdr.ScVal.scvVec(sigElements),
      })
    )
  );
  return true;
}

/**
 * Sign a dApp-supplied transaction with the wallet passkey and the fee payer.
 *
 * Mirrors the browser wallet: simulate in recording mode, sign each Soroban
 * address credential with the passkey, re-simulate in enforce mode so the
 * footprint covers the wallet contract storage that `__check_auth` reads, then
 * assemble and sign with the fee payer.
 */
/**
 * What a WalletConnect request is allowed to be.
 *
 * Only the first operation is rebuilt and submitted below, so anything after
 * it would be dropped from what the user approved while still appearing in the
 * request they were shown. A fee-bump carries someone else's inner transaction
 * and is not a contract call at all.
 *
 * The browser wallet has refused both since the audit; mobile did not, and
 * cast `tx.operations[0]` to an invokeHostFunction without ever checking that
 * it was one.
 */
function parseRequestTransaction(xdrString: string, networkPassphrase: string): Transaction {
  let tx: Transaction | FeeBumpTransaction;
  try {
    tx = TransactionBuilder.fromXDR(xdrString, networkPassphrase);
  } catch {
    throw new Error('The request does not contain a readable Stellar transaction.');
  }
  if (tx instanceof FeeBumpTransaction) {
    throw new Error('Fee-bump transactions are not accepted.');
  }
  if (tx.operations.length !== 1 || tx.operations[0].type !== 'invokeHostFunction') {
    throw new Error('The request must be a single contract call (one invokeHostFunction operation).');
  }
  return tx;
}

/**
 * Refuse any auth entry the passkey must not sign, before it is asked to sign
 * anything.
 *
 * Three separate refusals, and the third is the one that matters most. An
 * entry that authorises by source account would be authorised by the fee-payer
 * key signing the envelope, with no passkey involved at all. An entry for a
 * different address is not ours to sign. And an entry whose address genuinely
 * is this wallet can still authorise a call the transaction does not make --
 * that is the CR-1 attack, and an address check alone does not catch it, which
 * is why `assertEntryAuthorized` compares the invocation.
 *
 * With nothing left for the passkey to sign, the fee payer would sign and pay
 * for a transaction the user never authorised, so an empty set is refused too.
 */
function checkAuthEntries(
  authEntries: xdr.SorobanAuthorizationEntry[],
  walletAddress: string,
  tx: Transaction,
): void {
  const allowed = hostFunctionCalls(tx);
  for (const entry of authEntries) {
    assertEntryAuthorized(entry, { walletAddress, allowed });
  }
  if (authEntries.length === 0) {
    throw new Error('The request needs no authorization from this wallet, so there is nothing for it to sign.');
  }
}

/** What the network says that `tx` needs this wallet to approve, and the fee for it. Nothing the wallet must not sign is in it: that throws. */
async function neededAuth(rpc: SorobanRpc.Server, tx: Transaction): Promise<{ entries: xdr.SorobanAuthorizationEntry[]; fee: bigint }> {
  const network = getNetwork();
  // Encode once and check it here: a truncated or empty envelope reads at the
  // RPC as "could not unmarshal", which looks like a server-side problem.
  const encoded = tx.toXDR();
  assertRoundTrips(encoded, network.networkPassphrase, 'Smart-wallet transaction');

  // Small CPU leeway for host-function ECDSA verification not modeled by
  // recording-mode simulation.
  const sim = await rpc.simulateTransaction(tx, { cpuInstructions: 5_000_000 } as any);
  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw new Error(
      simulationErrorMessage({
        error: sim.error,
        flow: 'Smart-wallet transaction',
        rpcUrl: network.rpcUrl,
        network: network.name,
        xdrLength: encoded.length,
      }),
    );
  }
  const fee = BigInt(inclusionFee()) + BigInt(sim.minResourceFee);

  const walletAddress = await getWalletAddress();
  if (!walletAddress) throw new Error('No wallet registered');
  const entries = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result?.auth ?? [];
  checkAuthEntries(entries, walletAddress, tx);
  return { entries, fee };
}

/** A transaction that another app asks for, as it was on the screen. */
export type ApprovedForApp = {
  /** Connected from outside, through WalletConnect: then the rules of Veil Connect hold for it. */
  connected: boolean;
  /** Names what was read (readAskedCall). When it is something else by now, nothing is signed. */
  digest: string;
};

/** The token contracts that those rules can name, each found by its issuer. */
function knownTokens(): Record<string, string> {
  const { name, networkPassphrase } = getNetwork();
  const usdc = new Asset('USDC', getAssetIssuer('USDC', name)!);
  return { [Asset.native().contractId(networkPassphrase)]: 'XLM', [usdc.contractId(networkPassphrase)]: 'USDC' };
}

/** Throws, in words, what no app may have this wallet sign. */
async function refuseForApp(entries: xdr.SorobanAuthorizationEntry[], connected: boolean): Promise<void> {
  const wallet = (await getWalletAddress()) ?? '';
  const never = neverForAnApp(entries, wallet);
  if (never) throw new Error(never);
  if (!connected) return;
  const reading = readAuthEntries(entries, { wallet, spending: '', knownTokens: knownTokens() });
  if (!reading.ok) throw new Error(reading.reason);
}

/**
 * What an app's transaction would do, as the network says it is now: every call that
 * the wallet would approve, also the ones inside it. Signs nothing. Throws, in words,
 * what this wallet does not sign.
 */
export async function readAskedCall(xdrString: string, connected: boolean): Promise<{ details: RequestDetails; digest: string }> {
  const { networkPassphrase } = getNetwork();
  const tx = parseRequestTransaction(xdrString, networkPassphrase);
  const { entries, fee } = await neededAuth(getRpcServer(), tx);
  await refuseForApp(entries, connected);
  try {
    checkFee(fee, networkPassphrase);
  } catch {
    // What an app asks for may cost this much on any day: then it is not less later.
    throw new Error('The network fee of this call is above 0.5 XLM. Veil signs none that high, so nothing was sent.');
  }
  const { operationType, contractAddress, functionName, operationCount } = describeTransactionXdr(xdrString, networkPassphrase);
  return { details: { operationType, contractAddress, functionName, operationCount, ...describeApproved(entries, networkPassphrase) }, digest: digestOf(entries) };
}

export async function signXdrPayload(xdrString: string, asked?: ApprovedForApp): Promise<string> {
  const network = getNetwork();
  const rpc = getRpcServer();
  const feePayerKeypair = await getFeePayerKeypair();
  const tx = parseRequestTransaction(xdrString, network.networkPassphrase);
  // Before any passkey prompt: a refusal here must cost the user nothing but
  // an error, not a ceremony they then have to judge.
  const { entries: authEntries, fee } = await neededAuth(rpc, tx);
  checkFee(fee, network.networkPassphrase);
  await assertFeePayerCanCoverFee(feePayerKeypair.publicKey(), fee);
  if (asked) {
    await refuseForApp(authEntries, asked.connected);
    if (digestOf(authEntries) !== asked.digest) {
      throw new Error('What this call would do changed while you were reading it, so nothing was signed. Start again from the app.');
    }
  }

  // Recording-mode simulation returns auth entries with
  // signatureExpirationLedger=0 — set a real future ledger so the host doesn't
  // reject the auth as expired. The same value must appear in both the signed
  // preimage and the credential we attach.
  const latestLedger = await rpc.getLatestLedger();
  const validUntilLedger = latestLedger.sequence + 100;

  const networkId = await sha256(new TextEncoder().encode(network.networkPassphrase));
  for (const entry of authEntries) {
    await attachPasskeyCredential(entry, {
      rpc,
      networkPassphrase: network.networkPassphrase,
      networkId,
      validUntilLedger,
      probeSource: feePayerKeypair.publicKey(),
    });
  }

  const invokeOp = tx.operations[0] as Operation.InvokeHostFunction;
  const feePayerAccount = await rpc.getAccount(feePayerKeypair.publicKey());
  const builder = new TransactionBuilder(feePayerAccount, {
    fee: inclusionFee(),
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: invokeOp.func,
        auth: authEntries,
        source: invokeOp.source,
      })
    );
  await applyTxDeadline(builder, new Horizon.Server(network.horizonUrl));
  const signedTx = builder.build();

  const enforceSim = await rpc.simulateTransaction(signedTx);
  if (SorobanRpc.Api.isSimulationError(enforceSim)) {
    throw new Error(`Re-simulation (enforce mode) failed: ${enforceSim.error}`);
  }

  const assembled = SorobanRpc.assembleTransaction(signedTx, enforceSim).build();
  checkFee(assembled.fee, network.networkPassphrase);
  assembled.sign(feePayerKeypair);
  return assembled.toXDR();
}

/**
 * Sign one standalone Soroban authorization entry with the wallet passkey.
 *
 * SEP-43 `signAuthEntry` hands the wallet an entry rather than a transaction:
 * the dApp has already simulated, already built the footprint, and wants only the
 * credential filled in so it can assemble and submit the envelope itself. So
 * there is no re-simulation and no fee-payer signature here — the entry goes back
 * exactly as it arrived, with a signed credential attached.
 *
 * The credential is built by `attachPasskeyCredential`, the same code the
 * transaction path uses, so a provider signature and a WalletConnect signature
 * for the same payload are the same bytes. The caller (the dApp bridge) has
 * already confirmed the entry names *this* wallet account; this function will
 * happily sign any address credential it is given, which is why it is not the
 * place for that check.
 *
 * @throws when the entry carries no address credential, when the passkey is
 * unavailable, or when the user declines the prompt (`USER_REJECTED`).
 */
export async function signAuthEntryPayload(authEntryXdr: string): Promise<string> {
  const network = getNetwork();
  const rpc = getRpcServer();
  const feePayerKeypair = await getFeePayerKeypair();

  const entry = xdr.SorobanAuthorizationEntry.fromXDR(authEntryXdr, 'base64');

  // Same rule as the transaction path: recording-mode entries arrive with
  // expiration 0, and the host reads that as already expired. The value that
  // goes into the preimage and the value attached to the credential must match.
  const latestLedger = await rpc.getLatestLedger();
  const validUntilLedger = latestLedger.sequence + 100;
  const networkId = await sha256(new TextEncoder().encode(network.networkPassphrase));

  const signed = await attachPasskeyCredential(entry, {
    rpc,
    networkPassphrase: network.networkPassphrase,
    networkId,
    validUntilLedger,
    probeSource: feePayerKeypair.publicKey(),
  });
  if (!signed) {
    throw new Error('This authorization entry has no wallet credential to sign.');
  }

  return entry.toXDR('base64');
}

/**
 * Signs and sends, and gives the hash that the app looks it up by. Without an answer to
 * sending it, it may be in the ledger too: it is refused only when a node says so.
 */
async function signAndSubmitXdr(xdrString: string, asked: ApprovedForApp): Promise<string> {
  const network = getNetwork();
  const rpc = getRpcServer();
  const signedXDR = await signXdrPayload(xdrString, asked);
  const signedTx = TransactionBuilder.fromXDR(signedXDR, network.networkPassphrase);

  const sent = await withTimeLimit(rpc.sendTransaction(signedTx), SEND_LIMIT_MS).catch(() => null);
  if (sent?.status === 'ERROR' && !sequenceUsed(sent)) {
    throw new Error(rejectionFromResult(sent.errorResult));
  }
  return signedTx.hash().toString('hex');
}

// ── Request handling ──────────────────────────────────────────────────────────

/** What a request asks for, for the person to read before the passkey is asked for. */
export type RequestReading =
  | { is: 'call'; details: RequestDetails; digest: string }
  /** The wallet's address or network: nothing is signed. */
  | { is: 'question' };

/** Throws, in words, when the session a request came on has ended, or was made on another network or for another wallet. */
async function checkRequestSession({ topic, chainId: requested }: WalletConnectRequest): Promise<void> {
  const session = (await getWalletConnectClient()).getActiveSessions()[topic];
  if (!session || (session.expiry && session.expiry * 1000 <= Date.now())) {
    throw new Error('This dApp connection has ended. Reconnect the dApp and try again.');
  }
  // The request names its network. It has to be the one this wallet is on, and the
  // one the connection was made on.
  const chainId = getChainId();
  if (requested !== chainId) throw new Error(`This wallet is on ${chainId}; the request was for ${String(requested)}.`);
  const [namespace, reference, address] = parseWalletConnectSession(session, chainId).account.split(':');
  if (`${namespace}:${reference}` !== chainId || !address) {
    throw new Error(`This dApp was connected on ${address ? `${namespace}:${reference}` : 'no network'}, not ${chainId}.`);
  }
  if (address !== (await getWalletAddress())) throw new Error('This dApp was connected to another wallet. Reconnect the dApp and try again.');
}

/** Reads a request as the network says it is now. Signs nothing. Throws, in words, what this wallet does not sign. */
export async function readWalletConnectRequest(request: WalletConnectRequest): Promise<RequestReading> {
  const { method, params } = request;
  if (!WALLET_CONNECT_METHODS.includes(method)) throw new Error(`Veil does not sign this kind of request: ${method}`);
  if (!signsSomething(method)) return { is: 'question' };
  await checkRequestSession(request);
  const xdrString = extractRequestXdr(params);
  if (!xdrString) throw new Error('Missing XDR payload in WalletConnect request.');
  return { is: 'call', ...(await readAskedCall(xdrString, true)) };
}

/**
 * Sign and answer an incoming `session_request`. Errors are converted into
 * JSON-RPC error responses so the dApp always gets a definitive answer instead
 * of hanging, then re-thrown so the caller can surface them in the UI.
 *
 * `digest` names what was on the screen (readWalletConnectRequest): a call that
 * is another by now is not signed.
 */
export async function approveWalletConnectRequest(request: WalletConnectRequest, digest?: string): Promise<void> {
  const client = await getWalletConnectClient();
  const { topic, id, method, params } = request;

  let result: unknown;
  try {
    if (!WALLET_CONNECT_METHODS.includes(method)) throw new Error(`Veil does not sign this kind of request: ${method}`);
    if (signsSomething(method)) {
      await checkRequestSession(request);
      const xdrString = extractRequestXdr(params);
      if (!xdrString) throw new Error('Missing XDR payload in WalletConnect request.');
      if (!digest) throw new Error('This was not read yet, so nothing was signed.');
      const asked = { connected: true, digest };
      result = method === 'stellar_signXDR' ? { signedXDR: await signXdrPayload(xdrString, asked) } : { txHash: await signAndSubmitXdr(xdrString, asked) };
    } else if (method === 'stellar_getNetwork') {
      const network = getNetwork();
      result = { network: network.name === 'mainnet' ? 'PUBLIC' : 'TESTNET', networkPassphrase: network.networkPassphrase };
    } else {
      const address = await getWalletAddress();
      if (!address) throw new Error('No wallet registered');
      result = { address };
    }
    await client.respondSessionRequest({ topic, response: buildWcResult(id, result) });
    removePendingRequest(id, topic);
  } catch (error: unknown) {
    // A ceremony cancellation is the user declining; a ceremony refusal is not.
    // isUserRejection covers WalletConnect's own USER_REJECTED code, so both are
    // checked rather than widening either helper's text matching.
    const reason =
      isUserRejection(error) || isPasskeyCancellation(error)
        ? getSdkError('USER_REJECTED')
        : null;
    // What was signed or sent already stays so when only the telling failed.
    const response = result
      ? buildWcResult(id, result)
      : reason
        ? buildWcError(id, reason.code, reason.message)
        : buildWcError(id, WALLET_CONNECT_METHODS.includes(method) ? 5000 : 10001, errorMessage(error));

    await client.respondSessionRequest({ topic, response }).catch(() => {});
    removePendingRequest(id, topic);
    throw error;
  }
}

/**
 * Answer an incoming request with an explicit user rejection. It leaves the queue
 * also when the app cannot be told: a request that has ended takes no answer any
 * more, and its sheet closes with this no only.
 */
export async function rejectWalletConnectRequest(request: WalletConnectRequest): Promise<void> {
  const client = await getWalletConnectClient();
  const reason = getSdkError('USER_REJECTED');
  await client
    .respondSessionRequest({
      topic: request.topic,
      response: buildWcError(request.id, reason.code, reason.message),
    })
    .catch(() => {});
  removePendingRequest(request.id, request.topic);
}

// ── Subscriptions ─────────────────────────────────────────────────────────────

export function subscribeWalletConnectSessions(listener: SessionListener): () => void {
  sessionListeners.add(listener);
  listener([..._sessions]);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function subscribeWalletConnectProposal(listener: ProposalListener): () => void {
  proposalListeners.add(listener);
  listener(_pendingProposal);
  return () => {
    proposalListeners.delete(listener);
  };
}

export function subscribeWalletConnectRequests(listener: RequestListener): () => void {
  requestListeners.add(listener);
  listener([..._pendingRequests]);
  return () => {
    requestListeners.delete(listener);
  };
}

export function getWalletConnectSessions(): WalletConnectSession[] {
  return [..._sessions];
}

export function getPendingWalletConnectProposal(): WalletConnectProposal | null {
  return _pendingProposal;
}

export function getPendingWalletConnectRequests(): WalletConnectRequest[] {
  return [..._pendingRequests];
}

// ── Client lifecycle ──────────────────────────────────────────────────────────

async function initClient(): Promise<IWalletKit> {
  const projectId = process.env['EXPO_PUBLIC_WC_PROJECT_ID']?.trim();
  if (!projectId) {
    throw new Error('EXPO_PUBLIC_WC_PROJECT_ID is missing.');
  }

  // Show sessions from the last run immediately; the client overwrites them
  // with the authoritative list once it has finished restoring.
  _sessions = await loadStoredSessions();
  notifySessions();

  const client = await WalletKit.init({
    core: new Core({ projectId }),
    metadata: {
      name: 'Veil Wallet',
      description: 'Passkey-powered Stellar wallet.',
      url: 'https://veil.app',
      icons: ['https://veil.app/icon.png'],
    },
  });

  client.on('session_proposal', (proposal: any) => {
    _pendingProposal = proposal;
    notifyProposal();
  });

  client.on('session_delete', (event: any) => {
    _sessions = _sessions.filter((session) => session.topic !== event.topic);
    notifySessions();
    void persistSessions(_sessions);
  });

  client.on('session_request', (event: any) => {
    _pendingRequests = [..._pendingRequests, parseWalletConnectRequest(event)];
    notifyRequests();
  });

  _client = client;
  await syncSessionsFromClient(client);
  return client;
}

/**
 * Lazily initialise the WalletConnect client. Concurrent callers share one
 * in-flight init; a failed init is not cached, so a later call can retry.
 */
export function getWalletConnectClient(): Promise<IWalletKit> {
  if (_client) return Promise.resolve(_client);
  if (!_clientPromise) {
    _clientPromise = initClient().catch((error) => {
      _clientPromise = null;
      throw error;
    });
  }
  return _clientPromise;
}

// ── Pairing and sessions ──────────────────────────────────────────────────────

/** Pair with a dApp from a scanned or pasted `wc:` URI. */
export async function pairWalletConnect(uri: string): Promise<void> {
  const normalized = normalizeWalletConnectUri(uri);
  const client = await getWalletConnectClient();
  await client.pair({ uri: normalized });
}

export async function approveSession(
  proposal: WalletConnectProposal,
  contractAddress: string
): Promise<void> {
  if (!contractAddress.startsWith('C')) {
    throw new Error('Wallet address must be a Stellar contract address (C...).');
  }

  const client = await getWalletConnectClient();
  const chainId = getChainId();

  await client.approveSession({
    id: proposal.id,
    namespaces: {
      stellar: {
        methods: WALLET_CONNECT_METHODS,
        chains: [chainId],
        events: WALLET_CONNECT_EVENTS,
        accounts: [`${chainId}:${contractAddress}`],
      },
    },
  });

  _pendingProposal = null;
  notifyProposal();
  await syncSessionsFromClient(client);
}

export async function rejectSession(proposal: WalletConnectProposal): Promise<void> {
  const client = await getWalletConnectClient();
  await client.rejectSession({ id: proposal.id, reason: getSdkError('USER_REJECTED') });
  _pendingProposal = null;
  notifyProposal();
}

export async function disconnectSession(topic: string): Promise<void> {
  const client = await getWalletConnectClient();
  await client.disconnectSession({ topic, reason: getSdkError('USER_DISCONNECTED') });
  _sessions = _sessions.filter((session) => session.topic !== topic);
  notifySessions();
  await persistSessions(_sessions);
}

export async function disconnectAllSessions(): Promise<void> {
  const client = _client;
  if (client) {
    await Promise.all(
      _sessions.map((session) =>
        client
          .disconnectSession({ topic: session.topic, reason: getSdkError('USER_DISCONNECTED') })
          .catch(() => {})
      )
    );
  }
  _sessions = [];
  notifySessions();
  await persistSessions([]);
}
