/**
 * Mobile vault: real Soroban reads and owner-routed signing.
 *
 * RPC and every signing path are mocked; what must hold is that reads map
 * the contract's answers faithfully (and throw rather than render an empty
 * vault), owner-gated calls go through the account that actually owns the
 * vault — passkey smart wallet or classic spending account — and refuse
 * when this device holds neither, deploy passes owner/token/delay as
 * constructor arguments with no separate initialize, and a withdrawal's
 * execution window (`expires_at`/`expired`) maps through to status,
 * readiness and the permissionless expire call.
 */

import {
  Account,
  Asset,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

import { getFeePayerAddress } from '../activity';
import { invokeAsSpendingAccount, invokeAsWallet } from '../contractInvoke';
import { signAndSubmitSorobanXdr } from '../sorobanTx';
import {
  cancelVaultWithdrawal,
  configuredVaultContractId,
  deployVault,
  depositToVault,
  executeVaultWithdrawal,
  expireVaultWithdrawal,
  fetchVaultDetails,
  isVaultDeployConfigured,
  isWithdrawalExpirable,
  isWithdrawalExpired,
  isWithdrawalPending,
  isWithdrawalReady,
  queueVaultWithdrawal,
  vaultWasmHash,
  withdrawalStatus,
  type VaultWithdrawal,
} from '../vault';
import { signXdrPayload } from '../walletConnect';
import { getSignerSecret, getWalletAddress } from '../walletStore';

const mockNet = {
  current: {
    name: 'testnet' as 'testnet' | 'mainnet',
    displayName: 'Stellar Testnet',
    rpcUrl: 'https://rpc.invalid',
    horizonUrl: 'https://horizon.invalid',
    networkPassphrase: Networks.TESTNET,
  },
};

const mockRpc = {
  simulateTransaction: jest.fn(),
  getAccount: jest.fn(),
  sendTransaction: jest.fn(),
  getTransaction: jest.fn(),
};

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk');
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: class {
        constructor() {
          return mockRpc;
        }
      },
    },
  };
});
jest.mock('../network', () => ({ getNetwork: () => mockNet.current }));
jest.mock('../activity', () => ({ getFeePayerAddress: jest.fn() }));
jest.mock('../contractInvoke', () => ({
  invokeAsWallet: jest.fn(),
  invokeAsSpendingAccount: jest.fn(),
}));
jest.mock('../walletStore', () => ({
  getWalletAddress: jest.fn(),
  getSignerSecret: jest.fn(),
}));
jest.mock('../walletConnect', () => ({ signXdrPayload: jest.fn() }));
jest.mock('../passkey', () => ({ registerPasskeySigner: jest.fn(() => () => {}) }));
jest.mock('../sorobanTx', () => ({ signAndSubmitSorobanXdr: jest.fn() }));
jest.mock('../fees', () => ({ inclusionFee: () => '100' }));
jest.mock('expo-crypto', () => ({
  getRandomBytes: (n: number) => new Uint8Array(n).fill(7),
}));

const walletAddress = getWalletAddress as jest.MockedFunction<typeof getWalletAddress>;
const feePayerAddress = getFeePayerAddress as jest.MockedFunction<typeof getFeePayerAddress>;
const signerSecret = getSignerSecret as jest.MockedFunction<typeof getSignerSecret>;
const asWallet = invokeAsWallet as jest.MockedFunction<typeof invokeAsWallet>;
const asSpending = invokeAsSpendingAccount as jest.MockedFunction<typeof invokeAsSpendingAccount>;
const signPayload = signXdrPayload as jest.MockedFunction<typeof signXdrPayload>;
const signAndSubmit = signAndSubmitSorobanXdr as jest.MockedFunction<
  typeof signAndSubmitSorobanXdr
>;

// Generated per run: nothing here is a real account.
const spending = Keypair.random();
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 1));
const VAULT = StrKey.encodeContract(Buffer.alloc(32, 2));
const DEPLOYED = StrKey.encodeContract(Buffer.alloc(32, 9));
const NATIVE_TOKEN = Asset.native().contractId(Networks.TESTNET);
const WASM_HASH = 'ab'.repeat(32);

const ENV_KEYS = [
  'EXPO_PUBLIC_VAULT_WASM_HASH',
  'EXPO_PUBLIC_VAULT_WASM_HASH_TESTNET',
  'EXPO_PUBLIC_VAULT_WASM_HASH_MAINNET',
  'EXPO_PUBLIC_VAULT_CONTRACT_ID',
  'EXPO_PUBLIC_VAULT_CONTRACT_ID_TESTNET',
  'EXPO_PUBLIC_VAULT_CONTRACT_ID_MAINNET',
];

/** A contract struct as the chain returns it: a map with symbol keys. */
function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.entries(fields).map(
      ([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })
    )
  );
}

function configVal(owner: string, token: string = NATIVE_TOKEN): xdr.ScVal {
  return struct({
    owner: nativeToScVal(owner, { type: 'address' }),
    token: nativeToScVal(token, { type: 'address' }),
    delay_seconds: nativeToScVal(86_400n, { type: 'u64' }),
  });
}

/** The invoked method name of a simulated transaction. */
function invokedMethod(tx: { toEnvelope: () => xdr.TransactionEnvelope }): string {
  const op = tx.toEnvelope().v1().tx().operations()[0];
  return op.body().invokeHostFunctionOp().hostFunction().invokeContract().functionName().toString();
}

/** Answer simulations from a method → ScVal table. */
function answerReads(table: Record<string, xdr.ScVal>) {
  mockRpc.simulateTransaction.mockImplementation(async (tx: never) => {
    const method = invokedMethod(tx);
    const retval = table[method];
    if (!retval) return { error: `no such method ${method}` };
    return { result: { retval } };
  });
}

function deploymentMeta() {
  return {
    status: 'SUCCESS',
    resultMetaXdr: {
      switch: () => ({ name: 'transactionMetaV3' }),
      v3: () => ({
        sorobanMeta: () => ({
          returnValue: () => ({
            address: () => ({ contractId: () => Buffer.alloc(32, 9) }),
          }),
        }),
      }),
    },
  };
}

/** Constructor args of the create-contract op inside an envelope XDR. */
function constructorArgsOf(envelopeXdr: string): unknown[] {
  const tx = TransactionBuilder.fromXDR(envelopeXdr, Networks.TESTNET);
  const op = tx.toEnvelope().v1().tx().operations()[0];
  const hostFunction = op.body().invokeHostFunctionOp().hostFunction();
  expect(hostFunction.switch().name).toBe('hostFunctionTypeCreateContractV2');
  return hostFunction
    .createContractV2()
    .constructorArgs()
    .map((arg) => scValToNative(arg));
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of ENV_KEYS) delete process.env[key];
  mockNet.current = {
    name: 'testnet',
    displayName: 'Stellar Testnet',
    rpcUrl: 'https://rpc.invalid',
    horizonUrl: 'https://horizon.invalid',
    networkPassphrase: Networks.TESTNET,
  };
  walletAddress.mockResolvedValue(WALLET);
  feePayerAddress.mockResolvedValue(spending.publicKey());
  signerSecret.mockResolvedValue(spending.secret());
  asWallet.mockResolvedValue('wallet-hash');
  asSpending.mockResolvedValue('spending-hash');
  signPayload.mockImplementation(async (xdrString: string) => xdrString);
  signAndSubmit.mockResolvedValue('deploy-hash');
  mockRpc.getAccount.mockImplementation(async (address: string) => new Account(address, '1'));
  mockRpc.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'deploy-hash' });
  mockRpc.getTransaction.mockResolvedValue(deploymentMeta());
});

describe('configuration', () => {
  it('refuses to deploy unconfigured, with the variable to set', () => {
    expect(isVaultDeployConfigured()).toBe(false);
    expect(() => vaultWasmHash()).toThrow(/EXPO_PUBLIC_VAULT_WASM_HASH_TESTNET/);
  });

  it('reads the per-network hash, unsuffixed only as a testnet fallback', () => {
    process.env.EXPO_PUBLIC_VAULT_WASM_HASH = WASM_HASH;
    expect(vaultWasmHash()).toBe(WASM_HASH);

    mockNet.current = {
      ...mockNet.current,
      name: 'mainnet',
      displayName: 'Stellar Mainnet',
      networkPassphrase: Networks.PUBLIC,
    };
    expect(() => vaultWasmHash()).toThrow(/EXPO_PUBLIC_VAULT_WASM_HASH_MAINNET/);
    process.env.EXPO_PUBLIC_VAULT_WASM_HASH_MAINNET = WASM_HASH;
    expect(vaultWasmHash()).toBe(WASM_HASH);
  });

  it('rejects a malformed hash instead of deploying with it', () => {
    process.env.EXPO_PUBLIC_VAULT_WASM_HASH_TESTNET = 'not-a-hash';
    expect(isVaultDeployConfigured()).toBe(false);
  });

  it('attaches a configured contract id, ignoring a malformed one', () => {
    expect(configuredVaultContractId()).toBeNull();
    process.env.EXPO_PUBLIC_VAULT_CONTRACT_ID_TESTNET = VAULT;
    expect(configuredVaultContractId()).toBe(VAULT);
    process.env.EXPO_PUBLIC_VAULT_CONTRACT_ID_TESTNET = spending.publicKey();
    expect(configuredVaultContractId()).toBeNull();
  });
});

describe('fetchVaultDetails', () => {
  it('maps config, balances and withdrawals from chain reads', async () => {
    answerReads({
      get_config: configVal(WALLET),
      balance: nativeToScVal(50_000_000n, { type: 'i128' }),
      get_reserved_amount: nativeToScVal(20_000_000n, { type: 'i128' }),
      get_available_balance: nativeToScVal(30_000_000n, { type: 'i128' }),
      get_withdrawal_count: nativeToScVal(1n, { type: 'u64' }),
      get_withdrawal: struct({
        id: nativeToScVal(1n, { type: 'u64' }),
        to: nativeToScVal(spending.publicKey(), { type: 'address' }),
        amount: nativeToScVal(20_000_000n, { type: 'i128' }),
        queued_at: nativeToScVal(1_700_000_000n, { type: 'u64' }),
        unlock_at: nativeToScVal(1_700_086_400n, { type: 'u64' }),
        expires_at: nativeToScVal(1_700_691_200n, { type: 'u64' }),
        cancelled: nativeToScVal(false),
        executed: nativeToScVal(false),
        expired: nativeToScVal(false),
      }),
    });

    const details = await fetchVaultDetails(VAULT);
    expect(details.config).toEqual({ owner: WALLET, token: NATIVE_TOKEN, delaySeconds: 86_400 });
    expect(details.balanceXlm).toBe('5');
    expect(details.reservedXlm).toBe('2');
    expect(details.availableXlm).toBe('3');
    expect(details.withdrawals).toEqual([
      expect.objectContaining({
        id: 1,
        to: spending.publicKey(),
        amountXlm: '2',
        unlockAt: 1_700_086_400,
        expiresAt: 1_700_691_200,
        cancelled: false,
        executed: false,
        expired: false,
      }),
    ]);
  });

  it('throws on a simulation error rather than returning an empty vault', async () => {
    mockRpc.simulateTransaction.mockResolvedValue({ error: 'contract not found' });
    await expect(fetchVaultDetails(VAULT)).rejects.toThrow(/Could not read get_config/);
  });

  it('rejects a classic account address', async () => {
    await expect(fetchVaultDetails(spending.publicKey())).rejects.toThrow(/starts with C/);
    expect(mockRpc.simulateTransaction).not.toHaveBeenCalled();
  });
});

describe('owner-routed writes', () => {
  it('deposits from the smart wallet when it owns the vault', async () => {
    answerReads({ get_config: configVal(WALLET) });

    await expect(depositToVault({ contractId: VAULT, amountXlm: '1.5' })).resolves.toEqual({
      hash: 'wallet-hash',
    });
    expect(asWallet).toHaveBeenCalledTimes(1);
    const [token, method, args] = asWallet.mock.calls[0];
    expect(token).toBe(NATIVE_TOKEN);
    expect(method).toBe('transfer');
    expect(args.map((arg) => scValToNative(arg))).toEqual([WALLET, VAULT, 15_000_000n]);
    expect(asSpending).not.toHaveBeenCalled();
  });

  it('deposits from the spending account when it owns the vault', async () => {
    answerReads({ get_config: configVal(spending.publicKey()) });

    await expect(depositToVault({ contractId: VAULT, amountXlm: '1' })).resolves.toEqual({
      hash: 'spending-hash',
    });
    expect(asSpending).toHaveBeenCalledWith(
      spending.publicKey(),
      NATIVE_TOKEN,
      'transfer',
      expect.anything(),
      'Vault deposit'
    );
    expect(asWallet).not.toHaveBeenCalled();
  });

  it('refuses a deposit into a vault this device cannot withdraw from', async () => {
    answerReads({ get_config: configVal(Keypair.random().publicKey()) });

    await expect(depositToVault({ contractId: VAULT, amountXlm: '1' })).rejects.toThrow(
      /different account/
    );
    expect(asWallet).not.toHaveBeenCalled();
    expect(asSpending).not.toHaveBeenCalled();
  });

  it('refuses a deposit into a vault holding a different token', async () => {
    answerReads({ get_config: configVal(WALLET, VAULT) });

    await expect(depositToVault({ contractId: VAULT, amountXlm: '1' })).rejects.toThrow(
      /does not hold XLM/
    );
    expect(asWallet).not.toHaveBeenCalled();
  });

  it('queues and cancels as the owner read from chain', async () => {
    answerReads({ get_config: configVal(WALLET) });

    await queueVaultWithdrawal({ contractId: VAULT, to: spending.publicKey(), amountXlm: '2' });
    expect(asWallet).toHaveBeenCalledWith(VAULT, 'queue_withdrawal', expect.anything());
    expect(asWallet.mock.calls[0][2].map((arg) => scValToNative(arg))).toEqual([
      spending.publicKey(),
      20_000_000n,
    ]);

    await cancelVaultWithdrawal({ contractId: VAULT, withdrawalId: 3 });
    expect(asWallet).toHaveBeenLastCalledWith(VAULT, 'cancel_withdrawal', expect.anything());
    expect(asWallet.mock.calls[1][2].map((arg) => scValToNative(arg))).toEqual([3n]);
  });

  it('executes through the spending account, no passkey prompt', async () => {
    await expect(executeVaultWithdrawal({ contractId: VAULT, withdrawalId: 1 })).resolves.toEqual({
      hash: 'spending-hash',
    });
    expect(asSpending).toHaveBeenCalledWith(
      spending.publicKey(),
      VAULT,
      'execute_withdrawal',
      expect.anything(),
      'Vault withdrawal execute'
    );
    expect(asWallet).not.toHaveBeenCalled();
  });

  it('executes through the smart wallet when there is no spending account', async () => {
    feePayerAddress.mockResolvedValue(null);
    await executeVaultWithdrawal({ contractId: VAULT, withdrawalId: 1 });
    expect(asWallet).toHaveBeenCalledWith(VAULT, 'execute_withdrawal', expect.anything());
  });

  it('expires through the spending account, no passkey prompt', async () => {
    await expect(expireVaultWithdrawal({ contractId: VAULT, withdrawalId: 2 })).resolves.toEqual({
      hash: 'spending-hash',
    });
    expect(asSpending).toHaveBeenCalledWith(
      spending.publicKey(),
      VAULT,
      'expire_withdrawal',
      expect.anything(),
      'Vault withdrawal expire'
    );
    expect(asSpending.mock.calls[0][3].map((arg) => scValToNative(arg))).toEqual([2n]);
    expect(asWallet).not.toHaveBeenCalled();
  });

  it('expires through the smart wallet when there is no spending account', async () => {
    feePayerAddress.mockResolvedValue(null);
    await expireVaultWithdrawal({ contractId: VAULT, withdrawalId: 2 });
    expect(asWallet).toHaveBeenCalledWith(VAULT, 'expire_withdrawal', expect.anything());
  });
});

describe('withdrawal expiry', () => {
  const base: VaultWithdrawal = {
    id: 1,
    to: WALLET,
    amountStroops: 20_000_000n,
    amountXlm: '2',
    queuedAt: 1_000,
    unlockAt: 2_000,
    expiresAt: 3_000,
    cancelled: false,
    executed: false,
    expired: false,
  };

  it('is ready from unlock through expiresAt inclusive, never after', () => {
    expect(isWithdrawalReady(base, 1_999)).toBe(false);
    expect(isWithdrawalReady(base, 2_000)).toBe(true);
    expect(isWithdrawalReady(base, 3_000)).toBe(true);
    expect(isWithdrawalReady(base, 3_001)).toBe(false);
    expect(withdrawalStatus(base, 1_999)).toBe('Time-locked');
    expect(withdrawalStatus(base, 3_000)).toBe('Ready');
  });

  it('reports Expired once the window closes, before anyone expires it', () => {
    expect(isWithdrawalExpired(base, 3_000)).toBe(false);
    expect(isWithdrawalExpired(base, 3_001)).toBe(true);
    expect(withdrawalStatus(base, 3_001)).toBe('Expired');
    // Still pending on chain — reservation held, cancellable and expirable.
    expect(isWithdrawalPending(base)).toBe(true);
    expect(isWithdrawalExpirable(base, 3_000)).toBe(false);
    expect(isWithdrawalExpirable(base, 3_001)).toBe(true);
  });

  it('an expired withdrawal is neither pending, ready nor expirable again', () => {
    const expired = { ...base, expired: true };
    expect(isWithdrawalPending(expired)).toBe(false);
    expect(isWithdrawalReady(expired, 2_500)).toBe(false);
    expect(isWithdrawalExpirable(expired, 3_001)).toBe(false);
    expect(isWithdrawalExpired(expired, 2_500)).toBe(true);
    expect(withdrawalStatus(expired, 2_500)).toBe('Expired');
  });

  it('executed and cancelled keep their own status past the window', () => {
    expect(withdrawalStatus({ ...base, executed: true }, 3_001)).toBe('Executed');
    expect(withdrawalStatus({ ...base, cancelled: true }, 3_001)).toBe('Cancelled');
    expect(isWithdrawalPending({ ...base, executed: true })).toBe(false);
    expect(isWithdrawalPending({ ...base, cancelled: true })).toBe(false);
  });
});

describe('deployVault', () => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_VAULT_WASM_HASH_TESTNET = WASM_HASH;
  });

  it('deploys owned by the smart wallet, constructor args on the create op', async () => {
    const result = await deployVault({ delaySeconds: 86_400 });

    expect(result).toEqual({ hash: 'deploy-hash', contractId: DEPLOYED });
    expect(signPayload).toHaveBeenCalledTimes(1);
    // One operation, and it is the create — no initialize follows it.
    expect(constructorArgsOf(signPayload.mock.calls[0][0])).toEqual([
      WALLET,
      NATIVE_TOKEN,
      86_400n,
    ]);
    expect(mockRpc.sendTransaction).toHaveBeenCalledTimes(1);
    expect(signAndSubmit).not.toHaveBeenCalled();
  });

  it('deploys owned by the spending account when there is no smart wallet', async () => {
    walletAddress.mockResolvedValue(null);

    const result = await deployVault({ delaySeconds: 3_600 });

    expect(result).toEqual({ hash: 'deploy-hash', contractId: DEPLOYED });
    expect(signAndSubmit).toHaveBeenCalledTimes(1);
    const sent = signAndSubmit.mock.calls[0][0];
    expect(sent.signerSecret).toBe(spending.secret());
    expect(constructorArgsOf(sent.xdr)).toEqual([spending.publicKey(), NATIVE_TOKEN, 3_600n]);
    expect(signPayload).not.toHaveBeenCalled();
  });

  it('fails before any prompt when deployment is not configured', async () => {
    delete process.env.EXPO_PUBLIC_VAULT_WASM_HASH_TESTNET;

    await expect(deployVault({ delaySeconds: 86_400 })).rejects.toThrow(/not configured/);
    expect(signPayload).not.toHaveBeenCalled();
    expect(signAndSubmit).not.toHaveBeenCalled();
  });

  it('fails when the device has no account at all', async () => {
    walletAddress.mockResolvedValue(null);
    feePayerAddress.mockResolvedValue(null);

    await expect(deployVault({ delaySeconds: 86_400 })).rejects.toThrow(/No account/);
  });
});
