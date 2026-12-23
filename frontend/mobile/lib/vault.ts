/**
 * Time-locked vault on mobile — real Soroban reads and transactions.
 *
 * Mirrors `frontend/wallet/lib/vault.ts`, with the two differences mobile
 * forces:
 *
 * 1. **Who the owner is.** The web wallet's owner is its signer keypair. On
 *    mobile the primary account is the passkey smart wallet (`C...`), with a
 *    classic spending/fee-payer account (`G...`) beside it. A vault deployed
 *    here is owned by the smart wallet when there is one, and every
 *    owner-gated call (`queue_withdrawal`, `cancel_withdrawal`, and the SAC
 *    `transfer` a deposit is) is routed by the owner read back from chain:
 *    smart-wallet owner → `invokeAsWallet` (passkey `__check_auth`),
 *    spending-account owner → `invokeAsSpendingAccount` (its own signature,
 *    no prompt). That also means a vault created on web by a key this device
 *    does not hold can be attached and read, and its withdrawals executed
 *    (execution needs no owner auth), but queue/cancel/deposit refuse with a
 *    clear error instead of failing simulation.
 *
 * 2. **Deployment takes constructor arguments.** The vault contract's
 *    `__constructor(owner, token, delay)` replaces `initialize`, so deploy
 *    passes those three values as `constructorArgs` on the create-contract
 *    operation (CreateContractV2) and there is no separate initialize
 *    transaction. A withdrawal is likewise only executable inside its
 *    window: after `expires_at` it can be cancelled by the owner or expired
 *    permissionlessly (`expire_withdrawal`), never executed.
 *
 * Configuration follows the existing per-network `EXPO_PUBLIC_*` pattern
 * (see `lib/blend.ts`, `lib/veilIans.ts`): every variable is read by its full
 * literal name so Expo inlines it, the per-network name wins, and nothing is
 * invented — with no wasm hash configured, deploy fails with a clear error
 * while attaching an existing vault keeps working.
 */

import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import * as Crypto from 'expo-crypto';

import { getFeePayerAddress } from './activity';
import { invokeAsSpendingAccount, invokeAsWallet } from './contractInvoke';
import { inclusionFee } from './fees';
import { getNetwork } from './network';
import { rejectionFromResult } from './networkErrors';
import { registerPasskeySigner } from './passkey';
import { signAndSubmitSorobanXdr } from './sorobanTx';
import { signXdrPayload } from './walletConnect';
import { getSignerSecret, getWalletAddress } from './walletStore';

const STROOPS_PER_XLM = 10_000_000n;

export interface VaultConfig {
  owner: string;
  token: string;
  delaySeconds: number;
}

export interface VaultWithdrawal {
  id: number;
  to: string;
  amountStroops: bigint;
  amountXlm: string;
  queuedAt: number;
  unlockAt: number;
  /** Last timestamp at which execution is allowed (inclusive). */
  expiresAt: number;
  cancelled: boolean;
  executed: boolean;
  /** Terminally expired on chain via `expire_withdrawal`. */
  expired: boolean;
}

export interface VaultDetails {
  contractId: string;
  config: VaultConfig;
  balanceStroops: bigint;
  balanceXlm: string;
  reservedStroops: bigint;
  reservedXlm: string;
  availableStroops: bigint;
  availableXlm: string;
  withdrawals: VaultWithdrawal[];
}

/** Result of a submitted vault transaction. */
export type VaultTxResult = {
  hash: string;
};

/** Result of deploying a vault: the transaction and the contract it created. */
export type VaultDeployResult = VaultTxResult & {
  contractId: string;
};

// ── Configuration ────────────────────────────────────────────────────────────

/**
 * The vault wasm hash for the active network, or a clear error.
 *
 * Read by full literal name, per network first — Expo only inlines a public
 * env var it can see written out (the Blend pool ids shipped empty in a
 * release build for exactly this reason). The unsuffixed name is a testnet
 * fallback only, matching the web wallet: a hash configured for testnet must
 * never silently deploy on mainnet.
 */
export function vaultWasmHash(): string {
  const network = getNetwork();
  const value =
    network.name === 'mainnet'
      ? process.env.EXPO_PUBLIC_VAULT_WASM_HASH_MAINNET?.trim()
      : process.env.EXPO_PUBLIC_VAULT_WASM_HASH_TESTNET?.trim() ||
        process.env.EXPO_PUBLIC_VAULT_WASM_HASH?.trim();

  if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(
      `Vault deployment is not configured for ${network.displayName}. ` +
        `Set EXPO_PUBLIC_VAULT_WASM_HASH_${network.name.toUpperCase()} to the ` +
        'deployed vault wasm hash. Attaching an existing vault still works.',
    );
  }
  return value;
}

/** Whether this build can deploy a vault on the active network. */
export function isVaultDeployConfigured(): boolean {
  try {
    vaultWasmHash();
    return true;
  } catch {
    return false;
  }
}

/**
 * A vault contract id this build was configured with, if any — the screen
 * attaches it on open. Null when unset or not a contract address; a bad
 * value is ignored rather than attached, since reads against it could only
 * fail.
 */
export function configuredVaultContractId(): string | null {
  const network = getNetwork();
  const value =
    network.name === 'mainnet'
      ? process.env.EXPO_PUBLIC_VAULT_CONTRACT_ID_MAINNET?.trim()
      : process.env.EXPO_PUBLIC_VAULT_CONTRACT_ID_TESTNET?.trim() ||
        process.env.EXPO_PUBLIC_VAULT_CONTRACT_ID?.trim();
  return value && StrKey.isValidContract(value) ? value : null;
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

export function xlmToStroops(value: string): bigint {
  const amount = value.trim();
  if (!/^\d+(?:\.\d{0,7})?$/.test(amount)) {
    throw new Error('Enter a valid XLM amount with no more than 7 decimal places.');
  }

  const [whole, fraction = ''] = amount.split('.');
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, '0'));

  if (stroops <= 0n) {
    throw new Error('Amount must be greater than zero.');
  }
  return stroops;
}

export function stroopsToXlm(stroops: bigint): string {
  const negative = stroops < 0n;
  const absolute = negative ? -stroops : stroops;
  const whole = absolute / STROOPS_PER_XLM;
  const fraction = (absolute % STROOPS_PER_XLM)
    .toString()
    .padStart(7, '0')
    .replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

export function validateStellarAddress(value: string): string {
  const address = value.trim();
  try {
    Address.fromString(address);
  } catch {
    throw new Error('Enter a valid Stellar G... or C... address.');
  }
  return address;
}

export function formatDelay(seconds: number): string {
  if (seconds % 86_400 === 0) {
    const days = seconds / 86_400;
    return `${days} day${days === 1 ? '' : 's'}`;
  }
  if (seconds % 3_600 === 0) {
    const hours = seconds / 3_600;
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `${seconds.toLocaleString()} seconds`;
}

export function formatTimestamp(timestamp: number): string {
  return new Date(timestamp * 1_000).toLocaleString();
}

export function formatCountdown(unlockAt: number, now: number): string {
  const remaining = Math.max(0, unlockAt - now);
  if (remaining === 0) return 'Ready to execute';

  const days = Math.floor(remaining / 86_400);
  const hours = Math.floor((remaining % 86_400) / 3_600);
  const minutes = Math.floor((remaining % 3_600) / 60);
  const seconds = remaining % 60;

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

export function withdrawalStatus(withdrawal: VaultWithdrawal, now: number): string {
  if (withdrawal.executed) return 'Executed';
  if (withdrawal.cancelled) return 'Cancelled';
  if (isWithdrawalExpired(withdrawal, now)) return 'Expired';
  if (now >= withdrawal.unlockAt) return 'Ready';
  return 'Time-locked';
}

/**
 * Pending means the reservation is still held on chain: not cancelled,
 * executed or expired. A withdrawal past `expiresAt` that nobody has
 * expired yet is still pending — the owner can cancel it and anyone can
 * expire it — it just can no longer be executed.
 */
export function isWithdrawalPending(withdrawal: VaultWithdrawal): boolean {
  return !withdrawal.cancelled && !withdrawal.executed && !withdrawal.expired;
}

/**
 * The execution window has closed: either already expired on chain, or
 * `now` is past `expiresAt` (execution is allowed at exactly `expiresAt`).
 */
export function isWithdrawalExpired(withdrawal: VaultWithdrawal, now: number): boolean {
  return withdrawal.expired || now > withdrawal.expiresAt;
}

/** Past its window but not yet expired on chain, so `expire_withdrawal` applies. */
export function isWithdrawalExpirable(withdrawal: VaultWithdrawal, now: number): boolean {
  return isWithdrawalPending(withdrawal) && now > withdrawal.expiresAt;
}

export function isWithdrawalReady(withdrawal: VaultWithdrawal, now: number): boolean {
  return (
    isWithdrawalPending(withdrawal) && now >= withdrawal.unlockAt && now <= withdrawal.expiresAt
  );
}

/** Validate and normalize a whole-number withdrawal delay expressed in a given unit. */
export function parseDelaySeconds(value: string, unit: 'hours' | 'days'): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error('Enter a positive whole-number withdrawal delay.');
  }
  const multiplier = unit === 'days' ? 86_400 : 3_600;
  return parsed * multiplier;
}

// ── Reads ────────────────────────────────────────────────────────────────────

function asBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' || typeof value === 'string') return BigInt(value);
  throw new Error('Unexpected integer value returned by the vault contract.');
}

function asNumber(value: unknown): number {
  const number = Number(asBigInt(value));
  if (!Number.isSafeInteger(number)) {
    throw new Error('Vault value exceeds the safe integer range.');
  }
  return number;
}

/**
 * Simulate one read call and return its native value.
 *
 * Unlike `simulateRead` in `contractInvoke` (null means "could not read"),
 * vault reads throw: the screen has nothing honest to render for a vault it
 * could not read, and a stub-shaped empty vault is what this replaced.
 */
async function simulateCall(
  contract: Contract,
  method: string,
  ...args: xdr.ScVal[]
): Promise<unknown> {
  const network = getNetwork();
  const server = new SorobanRpc.Server(network.rpcUrl);
  // Simulation does not check the source account, so a throwaway address
  // serves and reading a vault needs no funded account on the device.
  const account = new Account(Keypair.random().publicKey(), '0');
  const transaction = new TransactionBuilder(account, {
    fee: inclusionFee(),
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const simulation = await server.simulateTransaction(transaction);
  if (SorobanRpc.Api.isSimulationError(simulation)) {
    throw new Error(`Could not read ${method} from the vault: ${simulation.error}`);
  }
  if (!simulation.result) {
    throw new Error(`Vault read ${method} returned no result.`);
  }
  return scValToNative(simulation.result.retval);
}

async function readVaultConfig(contractId: string): Promise<VaultConfig> {
  const raw = (await simulateCall(new Contract(contractId), 'get_config')) as Record<
    string,
    unknown
  >;
  return {
    owner: String(raw.owner),
    token: String(raw.token),
    delaySeconds: asNumber(raw.delay_seconds),
  };
}

/** Read a vault's config, balances and withdrawal queue from chain. */
export async function fetchVaultDetails(contractIdValue: string): Promise<VaultDetails> {
  const contractId = validateStellarAddress(contractIdValue);
  if (!StrKey.isValidContract(contractId)) {
    throw new Error('A vault address starts with C. That is a classic account, not a vault.');
  }
  const contract = new Contract(contractId);
  const config = await readVaultConfig(contractId);

  const token = new Contract(config.token);
  const [rawBalance, rawReserved, rawAvailable, rawCount] = await Promise.all([
    simulateCall(token, 'balance', nativeToScVal(contractId, { type: 'address' })),
    simulateCall(contract, 'get_reserved_amount'),
    simulateCall(contract, 'get_available_balance'),
    simulateCall(contract, 'get_withdrawal_count'),
  ]);

  const withdrawalCount = asNumber(rawCount);
  const withdrawals = await Promise.all(
    Array.from({ length: withdrawalCount }, async (_, index) => {
      const raw = (await simulateCall(
        contract,
        'get_withdrawal',
        nativeToScVal(BigInt(index + 1), { type: 'u64' }),
      )) as Record<string, unknown>;
      const amountStroops = asBigInt(raw.amount);
      return {
        id: asNumber(raw.id),
        to: String(raw.to),
        amountStroops,
        amountXlm: stroopsToXlm(amountStroops),
        queuedAt: asNumber(raw.queued_at),
        unlockAt: asNumber(raw.unlock_at),
        expiresAt: asNumber(raw.expires_at),
        cancelled: Boolean(raw.cancelled),
        executed: Boolean(raw.executed),
        expired: Boolean(raw.expired),
      };
    }),
  );

  const balanceStroops = asBigInt(rawBalance);
  const reservedStroops = asBigInt(rawReserved);
  const availableStroops = asBigInt(rawAvailable);

  return {
    contractId,
    config,
    balanceStroops,
    balanceXlm: stroopsToXlm(balanceStroops),
    reservedStroops,
    reservedXlm: stroopsToXlm(reservedStroops),
    availableStroops,
    availableXlm: stroopsToXlm(availableStroops),
    withdrawals: withdrawals.sort((left, right) => right.id - left.id),
  };
}

// ── Signing routing ──────────────────────────────────────────────────────────

type DeviceAccounts = {
  /** Passkey smart-wallet contract address, when this device has one. */
  wallet: string | null;
  /** Classic spending / fee-payer account, when this device has one. */
  spending: string | null;
};

async function deviceAccounts(): Promise<DeviceAccounts> {
  const [wallet, spending] = await Promise.all([
    getWalletAddress().catch(() => null),
    getFeePayerAddress().catch(() => null),
  ]);
  return { wallet, spending };
}

/**
 * Invoke `method` on `contractId` authorised as `owner`, through whichever
 * of this device's accounts the owner is. Refuses — before any prompt — when
 * the owner is neither.
 */
async function invokeAsOwner(
  owner: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  flow: string,
): Promise<string> {
  const { wallet, spending } = await deviceAccounts();
  if (wallet && owner === wallet) {
    return invokeAsWallet(contractId, method, args);
  }
  if (spending && owner === spending) {
    return invokeAsSpendingAccount(spending, contractId, method, args, flow);
  }
  throw new Error(
    'That vault belongs to a different account, so this device cannot sign for it. ' +
      'Nothing was sent.',
  );
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Deposit XLM into the vault: a native-SAC `transfer` from the vault's
 * owner. The guards mirror the web wallet — a deposit is a plain token
 * transfer, so nothing on chain stops it landing somewhere that is not a
 * vault, holds a different token, or belongs to an account this device
 * cannot withdraw from.
 */
export async function depositToVault(params: {
  contractId: string;
  amountXlm: string;
}): Promise<VaultTxResult> {
  const contractId = validateStellarAddress(params.contractId);
  const amountStroops = xlmToStroops(params.amountXlm);
  if (!StrKey.isValidContract(contractId)) {
    throw new Error('A vault address starts with C. Deposits only go to a vault contract.');
  }

  const network = getNetwork();
  const nativeToken = Asset.native().contractId(network.networkPassphrase);
  let config: VaultConfig;
  try {
    config = await readVaultConfig(contractId);
  } catch {
    throw new Error('That address is not an initialised vault. Nothing was sent.');
  }
  if (config.token !== nativeToken) {
    throw new Error(
      'That vault does not hold XLM, so XLM sent to it could never be withdrawn. Nothing was sent.',
    );
  }

  const hash = await invokeAsOwner(
    config.owner,
    nativeToken,
    'transfer',
    [
      nativeToScVal(config.owner, { type: 'address' }),
      nativeToScVal(contractId, { type: 'address' }),
      nativeToScVal(amountStroops, { type: 'i128' }),
    ],
    'Vault deposit',
  );
  return { hash };
}

export async function queueVaultWithdrawal(params: {
  contractId: string;
  to: string;
  amountXlm: string;
}): Promise<VaultTxResult> {
  const contractId = validateStellarAddress(params.contractId);
  const to = validateStellarAddress(params.to);
  const amountStroops = xlmToStroops(params.amountXlm);
  const { owner } = await readVaultConfig(contractId);

  const hash = await invokeAsOwner(
    owner,
    contractId,
    'queue_withdrawal',
    [
      nativeToScVal(to, { type: 'address' }),
      nativeToScVal(amountStroops, { type: 'i128' }),
    ],
    'Vault withdrawal queue',
  );
  return { hash };
}

export async function cancelVaultWithdrawal(params: {
  contractId: string;
  withdrawalId: number;
}): Promise<VaultTxResult> {
  const contractId = validateStellarAddress(params.contractId);
  const { owner } = await readVaultConfig(contractId);

  const hash = await invokeAsOwner(
    owner,
    contractId,
    'cancel_withdrawal',
    [nativeToScVal(BigInt(params.withdrawalId), { type: 'u64' })],
    'Vault withdrawal cancel',
  );
  return { hash };
}

/**
 * Invoke a permissionless vault method (`execute_withdrawal`,
 * `expire_withdrawal`). The contract needs no owner auth for these — the
 * destination was fixed at queue time and expiring only releases the
 * reservation — so they go through the spending account when there is one
 * (no passkey prompt for a call that authorises nothing), and only fall
 * back to the smart wallet otherwise.
 */
async function invokePermissionless(
  contractId: string,
  method: 'execute_withdrawal' | 'expire_withdrawal',
  withdrawalId: number,
  flow: string,
): Promise<VaultTxResult> {
  const args = [nativeToScVal(BigInt(withdrawalId), { type: 'u64' })];
  const { wallet, spending } = await deviceAccounts();

  if (spending) {
    const hash = await invokeAsSpendingAccount(spending, contractId, method, args, flow);
    return { hash };
  }
  if (wallet) {
    return { hash: await invokeAsWallet(contractId, method, args) };
  }
  throw new Error('No account on this device yet. Create or restore a wallet first.');
}

/** Execute a matured withdrawal, inside its execution window. */
export async function executeVaultWithdrawal(params: {
  contractId: string;
  withdrawalId: number;
}): Promise<VaultTxResult> {
  return invokePermissionless(
    validateStellarAddress(params.contractId),
    'execute_withdrawal',
    params.withdrawalId,
    'Vault withdrawal execute',
  );
}

/**
 * Expire a withdrawal whose execution window has closed, releasing its
 * reservation back to the available balance. Permissionless, like execution.
 */
export async function expireVaultWithdrawal(params: {
  contractId: string;
  withdrawalId: number;
}): Promise<VaultTxResult> {
  return invokePermissionless(
    validateStellarAddress(params.contractId),
    'expire_withdrawal',
    params.withdrawalId,
    'Vault withdrawal expire',
  );
}

// ── Deploy ───────────────────────────────────────────────────────────────────

type SorobanMeta = {
  returnValue: () => {
    address: () => {
      contractId: () => Uint8Array;
    };
  };
};

type TransactionMeta = {
  switch: () => { name: string };
  v3: () => { sorobanMeta: () => SorobanMeta };
  v4: () => { sorobanMeta: () => SorobanMeta };
};

function extractContractId(response: SorobanRpc.Api.GetTransactionResponse): string {
  if (response.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error('Vault deployment did not succeed.');
  }
  const meta = response.resultMetaXdr as unknown as TransactionMeta;
  const sorobanMeta =
    meta.switch().name === 'transactionMetaV4' ? meta.v4().sorobanMeta() : meta.v3().sorobanMeta();
  const rawContractId = sorobanMeta.returnValue().address().contractId();
  return StrKey.encodeContract(Buffer.from(rawContractId));
}

async function waitForDeployment(
  server: SorobanRpc.Server,
  hash: string,
): Promise<VaultDeployResult> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const result = await server.getTransaction(hash);
    if (result.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        throw new Error(`Vault deployment failed with status ${result.status}.`);
      }
      return { hash, contractId: extractContractId(result) };
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error('Vault deployment timed out. Check its status on Stellar Explorer.');
}

/**
 * Deploy a new vault owned by this device's smart wallet (or its spending
 * account when there is no smart wallet), with `owner`, the native token and
 * `delaySeconds` passed as constructor arguments on the create-contract
 * operation — no separate initialize call.
 *
 * The deployer address is the owner, so the contract id is derived from the
 * owner and the salt. A smart-wallet owner authorises through the passkey
 * ceremony (`signXdrPayload` signs each auth entry the simulation returns,
 * which covers both the create-contract deployer credential and any
 * `owner.require_auth()` in the constructor), with the fee payer as
 * transaction source. A spending-account owner signs for itself through
 * `signAndSubmitSorobanXdr`.
 */
export async function deployVault(params: {
  delaySeconds: number;
}): Promise<VaultDeployResult> {
  if (!Number.isSafeInteger(params.delaySeconds) || params.delaySeconds <= 0) {
    throw new Error('Withdrawal delay must be a positive whole number of seconds.');
  }
  // Config first: an unconfigured build should say so before any prompt.
  const wasmHash = vaultWasmHash();
  const network = getNetwork();
  const { wallet, spending } = await deviceAccounts();
  const owner = wallet ?? spending;
  if (!owner) {
    throw new Error('No account on this device yet. Create or restore a wallet first.');
  }

  const tokenAddress = Asset.native().contractId(network.networkPassphrase);
  const operation = Operation.createCustomContract({
    // An Address, not the string: the SDK calls toScAddress() on it.
    address: new Address(owner),
    wasmHash: Buffer.from(wasmHash, 'hex'),
    salt: Buffer.from(Crypto.getRandomBytes(32)),
    constructorArgs: [
      nativeToScVal(owner, { type: 'address' }),
      nativeToScVal(tokenAddress, { type: 'address' }),
      nativeToScVal(BigInt(params.delaySeconds), { type: 'u64' }),
    ],
  });

  const server = new SorobanRpc.Server(network.rpcUrl);

  if (wallet && owner === wallet) {
    if (!spending) throw new Error('No fee-payer key on this device.');
    const account = await server.getAccount(spending);
    const unsigned = new TransactionBuilder(account, {
      fee: inclusionFee(),
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(operation)
      .setTimeout(60)
      .build();

    const unregister = registerPasskeySigner();
    try {
      const signedXdr = await signXdrPayload(unsigned.toXDR());
      const signedTx = TransactionBuilder.fromXDR(signedXdr, network.networkPassphrase);
      const submitted = await server.sendTransaction(signedTx);
      if (submitted.status === 'ERROR') {
        throw new Error(`Vault deployment was rejected: ${rejectionFromResult(submitted.errorResult)}`);
      }
      return await waitForDeployment(server, submitted.hash);
    } finally {
      unregister();
    }
  }

  // Spending-account owner: it is also the transaction source, so the
  // deployer credential is the source-account credential the classic signing
  // path already carries. `signAndSubmitSorobanXdr` polls to success; the
  // contract id is then read back from that transaction's result meta.
  const carrier = new TransactionBuilder(new Account(owner, '0'), {
    fee: inclusionFee(),
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();

  const secret = await getSignerSecret();
  if (!secret || Keypair.fromSecret(secret).publicKey() !== owner) {
    throw new Error('The spending account on this device has changed. Reopen this screen and try again.');
  }
  const hash = await signAndSubmitSorobanXdr({
    xdr: carrier.toXDR(),
    signerSecret: secret,
    rpcUrl: network.rpcUrl,
    networkPassphrase: network.networkPassphrase,
    horizonUrl: network.horizonUrl,
    flow: 'Vault deployment',
  });
  return waitForDeployment(server, hash);
}
