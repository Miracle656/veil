/**
 * The six things `__check_auth` needs from `signXdrPayload()`.
 *
 * A passkey-signed Soroban transaction only verifies when all six are right at
 * once, and getting any one wrong fails on-chain with an error that does not say
 * which. Each describe block below is one requirement, stated as a rule, with the
 * on-chain failure it prevents. The rejections themselves happen on-chain: in the
 * Soroban host (expiry, footprint, sequence, secp256r1 low-S) or in the contract
 * (vector format, see `contracts/invisible_wallet/src/auth_failure_tests.rs`).
 * This suite pins the wallet's half: that it builds what those checks accept.
 *
 * Nothing here touches a network or a device. The RPC is a fake that answers
 * the three simulations the function makes, and the passkey is a real P-256 key
 * behind a mocked `react-native-passkeys`, so every signature in the output can
 * be verified the way the contract verifies it.
 */
import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { createHash, generateKeyPairSync, verify } from 'crypto';

import { say } from '../../services/say';
import { errorMessage } from '../errorMessage';
import { registerPasskeySigner } from '../passkey';
import { approveWalletConnectRequest, readAskedCall, signXdrPayload } from '../walletConnect';

// ── Fixtures ─────────────────────────────────────────────────────────────────

const FEE_PAYER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x55));
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 0x11));
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 0x22));
const RECIPIENT = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x33)).publicKey();
const DAPP_SOURCE = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x44)).publicKey();

const LATEST_LEDGER = 1_000;
const FEE_PAYER_SEQUENCE = '41';
const WALLET_NONCE = 5n;
const AUTH_NONCE = 777n;

// The passkey. `mock` prefix: jest.mock factories may only close over these.
const mockPasskey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const mockPasskeyPublicKey = mockPasskey.publicKey
  .export({ format: 'der', type: 'spki' })
  .subarray(-65); // uncompressed SEC1 point: 0x04 || x || y
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

// ── Module mocks ─────────────────────────────────────────────────────────────

// The WalletConnect client and its React Native polyfills load at import time
// and are ESM-only. signXdrPayload uses none of them.
jest.mock('../polyfills', () => ({}));
jest.mock('@walletconnect/core', () => ({ Core: jest.fn() }));
jest.mock('@walletconnect/utils', () => ({ getSdkError: jest.fn() }));
/** What a connected app is told. */
const mockAnswer = jest.fn();
jest.mock('@reown/walletkit', () => ({
  WalletKit: {
    init: async () => ({
      on: () => undefined,
      getActiveSessions: () => ({ t: { topic: 't', namespaces: { stellar: { accounts: [`stellar:testnet:${require('@stellar/stellar-sdk').StrKey.encodeContract(Buffer.alloc(32, 0x11))}`] } } } }),
      respondSessionRequest: async ({ response }: { response: unknown }) => mockAnswer(response),
    }),
  },
}));

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digest: async (_alg: string, data: Uint8Array) =>
    Uint8Array.from(require('crypto').createHash('sha256').update(data).digest()).buffer,
  getRandomBytes: (n: number) => new Uint8Array(n),
}));

jest.mock('../walletStore', () => ({
  getSignerSecret: async () =>
    require('@stellar/stellar-sdk').Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x55)).secret(),
  getPasskeyId: async () => 'dGVzdC1jcmVkZW50aWFs',
  getPasskeyPublicKey: async () => Buffer.from(mockPasskeyPublicKey).toString('hex'),
  getWalletAddress: async () =>
    require('@stellar/stellar-sdk').StrKey.encodeContract(Buffer.alloc(32, 0x11)),
}));

let mockPassphrase: string = Networks.TESTNET;
jest.mock('../network', () => ({
  getNetwork: () => ({
    name: mockPassphrase === 'Test SDF Network ; September 2015' ? 'testnet' : 'mainnet',
    networkPassphrase: mockPassphrase,
    rpcUrl: 'https://rpc.invalid',
    horizonUrl: 'https://horizon.invalid',
  }),
}));
// The network's own time is asked of Horizon, which there is none of here.
jest.mock('../../shared/lib/txValidity', () => ({ applyTxDeadline: async (builder: { setTimeout: (seconds: number) => void }) => builder.setTimeout(90) }));

/** The XLM, in units, that the spending account has free. */
let mockFree = 100_000_000n;
jest.mock('../feePayerCheck', () => ({
  ...jest.requireActual('../feePayerCheck'),
  assertFeePayerCanCoverFee: async (address: string, needed: bigint) => {
    if (needed > mockFree) throw new Error(`${address} needs ${needed} and has ${mockFree}`);
  },
}));

/** What the authenticator was asked to sign, and what it returned. */
const mockCeremonies: { challenge: string; derSignature: Buffer }[] = [];

jest.mock('react-native-passkeys', () => ({
  isSupported: () => true,
  get: async ({ challenge, rpId }: { challenge: string; rpId: string }) => {
    const nodeCrypto = require('crypto');
    const b64url = (b: Buffer) => b.toString('base64url');
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge, origin: `https://${rpId}` }),
    );
    // rpIdHash || flags (UP | UV) || signCount
    const authData = Buffer.concat([
      nodeCrypto.createHash('sha256').update(rpId).digest(),
      Buffer.from([0x05, 0, 0, 0, 1]),
    ]);
    const signed = Buffer.concat([
      authData,
      nodeCrypto.createHash('sha256').update(clientDataJSON).digest(),
    ]);
    const raw: Buffer = nodeCrypto.sign('sha256', signed, {
      key: mockPasskey.privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    // Authenticators may return either s or n - s; both verify under plain
    // ECDSA. Always return the high one, which Soroban's secp256r1_verify rejects.
    const derSignature = mockToHighSDer(raw);
    mockCeremonies.push({ challenge, derSignature });
    return {
      response: {
        authenticatorData: b64url(authData),
        clientDataJSON: b64url(clientDataJSON),
        signature: b64url(derSignature),
      },
    };
  },
}));

function mockToHighSDer(raw: Buffer): Buffer {
  const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
  const toBig = (b: Buffer) => BigInt(`0x${b.toString('hex')}`);
  const toDerInt = (v: bigint) => {
    let bytes = Buffer.from(v.toString(16).padStart(64, '0'), 'hex');
    while (bytes.length > 1 && bytes[0] === 0 && bytes[1] < 0x80) bytes = bytes.subarray(1);
    if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
    return Buffer.concat([Buffer.from([0x02, bytes.length]), bytes]);
  };
  const r = toBig(raw.subarray(0, 32));
  let s = toBig(raw.subarray(32));
  if (s <= n >> 1n) s = n - s;
  const body = Buffer.concat([toDerInt(r), toDerInt(s)]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}

// ── Fake RPC ─────────────────────────────────────────────────────────────────

function contractInstanceKey(contractId: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

function sorobanData(readOnly: xdr.LedgerKey[], resourceFee: number): string {
  return new SorobanDataBuilder()
    .setFootprint(readOnly, [])
    .setResources(1_000_000, 10_000, 1_000)
    .setResourceFee(resourceFee)
    .build()
    .toXDR('base64');
}

// Recording mode sees the token call but not the wallet's own storage, because
// `__check_auth` does not run until the entry is signed. Enforce mode does.
const recordingData = () => sorobanData([contractInstanceKey(TOKEN)], asks.recording);
const enforceData = () => sorobanData([contractInstanceKey(TOKEN), contractInstanceKey(WALLET)], asks.enforce);

const TRANSFER_ARGS = [
  nativeToScVal(Address.fromString(WALLET)),
  nativeToScVal(Address.fromString(RECIPIENT)),
  nativeToScVal(100n, { type: 'i128' }),
];

function recordingAuthEntry(): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(WALLET).toScAddress(),
        nonce: xdr.Int64.fromString(AUTH_NONCE.toString()),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(TOKEN).toScAddress(),
          functionName: 'transfer',
          args: TRANSFER_ARGS,
        }),
      ),
      subInvocations: [],
    }),
  });
}

/**
 * What recording-mode simulation hands back. `null` means the honest entry.
 *
 * The point of the guard is that this value is network input: the RPC chooses
 * it, so every shape it can take has to be refused on its own merits rather
 * than trusted because a simulation returned it.
 */
let authEntriesOverride: xdr.SorobanAuthorizationEntry[] | null = null;

type NonceProbe = () => { error?: string; retval?: xdr.ScVal } | Error;

let nonceProbe: NonceProbe;
let simulations: { kind: 'recording' | 'nonce' | 'enforce' }[];
/** What the network asks for the call, in stroops: as first read, and once it is signed. */
let asks = { recording: 50_000, enforce: 90_000 };

function invokedFunctionName(tx: Transaction): string {
  const op = tx.operations[0] as Operation.InvokeHostFunction;
  return op.func.invokeContract().functionName().toString();
}

function isSigned(tx: Transaction): boolean {
  const op = tx.operations[0] as Operation.InvokeHostFunction;
  return (op.auth ?? []).some(
    (entry) => entry.credentials().address().signature().switch().name !== 'scvVoid',
  );
}

async function fakeSimulate(tx: Transaction) {
  const base = { id: '1', latestLedger: LATEST_LEDGER, events: [] };

  if (invokedFunctionName(tx) === 'get_nonce') {
    simulations.push({ kind: 'nonce' });
    const outcome = nonceProbe();
    if (outcome instanceof Error) throw outcome;
    if (outcome.error) return SorobanRpc.parseRawSimulation({ ...base, error: outcome.error });
    return SorobanRpc.parseRawSimulation({
      ...base,
      transactionData: recordingData(),
      minResourceFee: '100',
      results: [{ auth: [], xdr: outcome.retval!.toXDR('base64') }],
    });
  }

  const enforce = isSigned(tx);
  simulations.push({ kind: enforce ? 'enforce' : 'recording' });
  return SorobanRpc.parseRawSimulation({
    ...base,
    transactionData: enforce ? enforceData() : recordingData(),
    minResourceFee: String(enforce ? asks.enforce : asks.recording),
    results: [
      {
        auth: enforce
          ? []
          : (authEntriesOverride ?? [recordingAuthEntry()]).map((e) => e.toXDR('base64')),
        xdr: xdr.ScVal.scvVoid().toXDR('base64'),
      },
    ],
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** An unsigned `transfer` from the wallet, as a dApp would send it. */
function dappTransaction(): string {
  return new TransactionBuilder(new Account(DAPP_SOURCE, '9'), {
    fee: '100',
    networkPassphrase: mockPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({ contract: TOKEN, function: 'transfer', args: TRANSFER_ARGS }),
    )
    .setTimeout(30)
    .build()
    .toXDR();
}

async function sign_(): Promise<Transaction> {
  const signed = await signXdrPayload(dappTransaction());
  return TransactionBuilder.fromXDR(signed, Networks.TESTNET) as Transaction;
}

function hostOp(tx: Transaction): Operation.InvokeHostFunction {
  return tx.operations[0] as Operation.InvokeHostFunction;
}

function walletCredentials(tx: Transaction): xdr.SorobanAddressCredentials {
  const auth = hostOp(tx).auth ?? [];
  expect(auth).toHaveLength(1);
  return auth[0].credentials().address();
}

function signatureVector(tx: Transaction): xdr.ScVal[] {
  return walletCredentials(tx).signature().vec() ?? [];
}

beforeAll(() => {
  registerPasskeySigner();
});

beforeEach(() => {
  mockPassphrase = Networks.TESTNET;
  asks = { recording: 50_000, enforce: 90_000 };
  mockFree = 100_000_000n;
  authEntriesOverride = null;
  mockCeremonies.length = 0;
  simulations = [];
  nonceProbe = () => ({ retval: nativeToScVal(WALLET_NONCE, { type: 'u64' }) });
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(
    fakeSimulate as unknown as SorobanRpc.Server['simulateTransaction'],
  );
  jest
    .spyOn(SorobanRpc.Server.prototype, 'getLatestLedger')
    .mockResolvedValue({ id: 'x', protocolVersion: '22', sequence: LATEST_LEDGER });
  jest
    .spyOn(SorobanRpc.Server.prototype, 'getAccount')
    .mockImplementation(async (id: string) => new Account(id, FEE_PAYER_SEQUENCE));
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

// ── 1. Host function ─────────────────────────────────────────────────────────

describe('requirement 1: the host function', () => {
  // The dApp's invocation must reach the chain unchanged, carrying the signed
  // auth entry. Drop the entry and the host has nothing to call __check_auth
  // with; alter the call and the signed payload no longer matches it.

  it('resubmits the dApp host function unchanged', async () => {
    const input = TransactionBuilder.fromXDR(dappTransaction(), Networks.TESTNET) as Transaction;
    const output = await sign_();

    expect(output.operations).toHaveLength(1);
    expect(hostOp(output).func.toXDR('base64')).toBe(hostOp(input).func.toXDR('base64'));
  });

  it('attaches the signed wallet auth entry to it', async () => {
    const output = await sign_();

    const credentials = walletCredentials(output);
    expect(Address.fromScAddress(credentials.address()).toString()).toBe(WALLET);
    expect(credentials.signature().switch().name).toBe('scvVec');
  });
});

// ── 2. Low-S ─────────────────────────────────────────────────────────────────

describe('requirement 2: a low-S signature', () => {
  // Soroban's secp256r1_verify rejects s > n/2 to stop signature malleability,
  // and authenticators are free to return either form. The authenticator in
  // this suite always returns the high one.

  it('is given a high-S signature by the authenticator', async () => {
    await sign_();

    const der = mockCeremonies[0].derSignature;
    const sLength = der[5 + der[3]];
    const s = BigInt(`0x${der.subarray(der.length - sLength).toString('hex')}`);
    expect(s > P256_N >> 1n).toBe(true);
  });

  it('puts a low-S signature in the credential, still valid for the passkey', async () => {
    const vector = signatureVector(await sign_());
    const authData = Buffer.from(vector[1].bytes());
    const clientDataJSON = Buffer.from(vector[2].bytes());
    const signature = Buffer.from(vector[3].bytes());

    expect(signature).toHaveLength(64);
    const s = BigInt(`0x${signature.subarray(32).toString('hex')}`);
    expect(s <= P256_N >> 1n).toBe(true);

    const signed = Buffer.concat([authData, createHash('sha256').update(clientDataJSON).digest()]);
    expect(
      verify('sha256', signed, { key: mockPasskey.publicKey, dsaEncoding: 'ieee-p1363' }, signature),
    ).toBe(true);
  });
});

// ── 3. Expiration ledger ─────────────────────────────────────────────────────

describe('requirement 3: an expiration ledger', () => {
  // Recording-mode simulation returns entries with signatureExpirationLedger 0,
  // which the host treats as already expired. A real future ledger has to go
  // into both the credential and the preimage the passkey signs; if the two
  // differ, the host computes a different payload and the challenge check fails.

  it('sets a future expiration on the credential', async () => {
    const credentials = walletCredentials(await sign_());

    expect(credentials.signatureExpirationLedger()).toBe(LATEST_LEDGER + 100);
  });

  it('signs the same expiration it attaches', async () => {
    const output = await sign_();
    const credentials = walletCredentials(output);

    const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: hash(Buffer.from(Networks.TESTNET)),
        nonce: credentials.nonce(),
        invocation: (hostOp(output).auth ?? [])[0].rootInvocation(),
        signatureExpirationLedger: credentials.signatureExpirationLedger(),
      }),
    );
    // What the host will compute is what the passkey must have been asked to sign.
    const expectedChallenge = hash(preimage.toXDR()).toString('base64url');

    expect(mockCeremonies[0].challenge).toBe(expectedChallenge);
  });
});

// ── 4. Footprint ─────────────────────────────────────────────────────────────

describe('requirement 4: a footprint from re-simulation', () => {
  // __check_auth reads the wallet's own storage (signers, nonce, rp id). Recording
  // mode cannot see those reads because the entry is unsigned when it runs, so
  // its footprint omits them and the transaction fails with a footprint error.
  // Only a second, enforce-mode simulation of the signed transaction finds them.

  it('simulates again after signing', async () => {
    await sign_();

    expect(simulations.map((s) => s.kind)).toEqual(['recording', 'nonce', 'enforce']);
  });

  it('assembles with the enforce-mode footprint, which includes the wallet', async () => {
    const output = await sign_();
    const data = output.toEnvelope().v1().tx().ext().sorobanData();
    const readOnly = data.resources().footprint().readOnly().map((key) => key.toXDR('base64'));

    expect(readOnly).toContain(contractInstanceKey(WALLET).toXDR('base64'));
    expect(data.resourceFee().toString()).toBe('90000');
  });
});

// ── 5. Sequence ──────────────────────────────────────────────────────────────

describe('requirement 5: the right sequence', () => {
  // The fee payer is the transaction source, so its next sequence number has to
  // come from the network at signing time. A stale or invented one fails with
  // txBadSeq before __check_auth is ever reached.

  it('uses the fee payer as source, at its next sequence number', async () => {
    const output = await sign_();

    expect(output.source).toBe(FEE_PAYER.publicKey());
    expect(output.sequence).toBe((BigInt(FEE_PAYER_SEQUENCE) + 1n).toString());
  });

  it('is signed by the fee payer', async () => {
    const output = await sign_();

    expect(output.signatures).toHaveLength(1);
    expect(FEE_PAYER.verify(output.hash(), output.signatures[0].signature())).toBe(true);
  });
});

// ── 6. Five-element signature vector ─────────────────────────────────────────

describe('requirement 6: a 5-element signature vector', () => {
  // __check_auth's WebAuthn branch accepts exactly
  // [pubkey, authData, clientDataJSON, signature, nonce] and rejects anything
  // else as InvalidSignatureFormat (#2). The nonce is the wallet's own counter,
  // read through get_nonce.

  it('sends [pubkey, authData, clientDataJSON, signature, nonce]', async () => {
    const vector = signatureVector(await sign_());

    expect(vector).toHaveLength(5);
    expect(Buffer.from(vector[0].bytes())).toEqual(Buffer.from(mockPasskeyPublicKey));
    expect(vector[4].switch().name).toBe('scvU64');
    expect(scValToNative(vector[4])).toBe(WALLET_NONCE);
  });

  it('still sends 5 elements when the nonce read fails once and then succeeds', async () => {
    jest.useFakeTimers();
    let calls = 0;
    nonceProbe = () =>
      ++calls === 1
        ? new Error('socket hang up')
        : { retval: nativeToScVal(WALLET_NONCE, { type: 'u64' }) };

    const pending = sign_();
    await jest.runAllTimersAsync();
    const vector = signatureVector(await pending);

    expect(vector).toHaveLength(5);
  });

  it('refuses to sign, rather than drop the nonce, when the read keeps failing', async () => {
    // Dropping it is what broke the first mainnet spend: a transient RPC error
    // was read as "legacy wallet" and the contract rejected the 4-element vector.
    jest.useFakeTimers();
    nonceProbe = () => ({ error: 'HostError: Error(Storage, ExceededLimit) — rate limited' });

    const pending = sign_();
    const assertion = expect(pending).rejects.toThrow(/Could not read the wallet nonce/);
    await jest.runAllTimersAsync();
    await assertion;
    expect(mockCeremonies).toHaveLength(0);
  });

  it('drops the nonce only for a wallet that has no get_nonce at all', async () => {
    // Legacy wallets predate get_nonce and verify a 4-element vector. This is
    // the only path allowed to produce one.
    nonceProbe = () => ({ error: 'HostError: Error(WasmVm, MissingValue)' });

    const vector = signatureVector(await sign_());

    expect(vector).toHaveLength(4);
  });
});


/**
 * H-6: what the wallet refuses to sign, and refuses before asking.
 *
 * Mobile had none of these checks. `attachPasskeyCredential` read the contract
 * address out of the entry, fetched a nonce for it and signed, never comparing
 * it to this wallet; `signXdrPayload` cast `tx.operations[0]` to an
 * invokeHostFunction without checking that it was one, and dropped every
 * operation after the first.
 *
 * Each case asserts `mockCeremonies` is still empty. A guard that refuses after
 * the user has already approved a passkey prompt has not protected anyone - and
 * on this path the prompt is the only thing the user ever sees.
 */
describe('H-6: refusing what the simulation should not be allowed to ask for', () => {
  const ATTACKER = StrKey.encodeContract(Buffer.alloc(32, 0x99));

  function hostileEntry(options: {
    credentialAddress?: string;
    contract?: string;
    fn?: string;
    args?: xdr.ScVal[];
  }): xdr.SorobanAuthorizationEntry {
    const {
      credentialAddress = WALLET,
      contract = TOKEN,
      fn = 'transfer',
      args = TRANSFER_ARGS,
    } = options;
    return new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(credentialAddress).toScAddress(),
          nonce: xdr.Int64.fromString(AUTH_NONCE.toString()),
          signatureExpirationLedger: 0,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(contract).toScAddress(),
            functionName: fn,
            args,
          }),
        ),
        subInvocations: [],
      }),
    });
  }

  it('signs the honest entry, so the refusals below are not just a broken path', async () => {
    await expect(sign_()).resolves.toBeDefined();
    expect(mockCeremonies.length).toBe(1);
  });

  it('refuses an entry authorizing a call this transaction does not make', async () => {
    // The CR-1 shape: the credential address genuinely IS this wallet, so an
    // address check passes. What gives it away is the invocation - the dApp
    // asked for `transfer`, the RPC came back asking to sign `set_admin`.
    authEntriesOverride = [hostileEntry({ fn: 'set_admin' })];
    await expect(sign_()).rejects.toThrow(/not a call this transaction makes/i);
    expect(mockCeremonies).toHaveLength(0);
  });

  it('refuses an entry whose arguments were changed', async () => {
    // Same contract, same function, different recipient. Comparing contract and
    // function name alone would wave this through.
    authEntriesOverride = [
      hostileEntry({
        args: [
          nativeToScVal(Address.fromString(WALLET)),
          nativeToScVal(Address.fromString(ATTACKER)),
          nativeToScVal(100n, { type: 'i128' }),
        ],
      }),
    ];
    await expect(sign_()).rejects.toThrow(/not a call this transaction makes/i);
    expect(mockCeremonies).toHaveLength(0);
  });

  it('refuses an entry that asks this wallet to authorize a different address', async () => {
    authEntriesOverride = [hostileEntry({ credentialAddress: ATTACKER })];
    await expect(sign_()).rejects.toThrow(/different address/i);
    expect(mockCeremonies).toHaveLength(0);
  });

  it('refuses an entry credentialed by the source account', async () => {
    // Nothing for the passkey to do: the fee-payer key signing the envelope
    // would satisfy this entry on its own.
    authEntriesOverride = [
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: hostileEntry({}).rootInvocation(),
      }),
    ];
    await expect(sign_()).rejects.toThrow(/not an address credential/i);
    expect(mockCeremonies).toHaveLength(0);
  });

  it('refuses a simulation that asks for no authorization at all', async () => {
    // The fee payer would otherwise sign and pay for a transaction the user
    // never authorized.
    authEntriesOverride = [];
    await expect(sign_()).rejects.toThrow(/nothing for it to sign/i);
    expect(mockCeremonies).toHaveLength(0);
  });

  it('refuses a request carrying more than one operation', async () => {
    // Only the first is rebuilt and submitted, so the rest would vanish from
    // what the user approved.
    const two = new TransactionBuilder(new Account(DAPP_SOURCE, '9'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeContractFunction({ contract: TOKEN, function: 'transfer', args: TRANSFER_ARGS }),
      )
      .addOperation(
        Operation.invokeContractFunction({ contract: TOKEN, function: 'set_admin', args: [] }),
      )
      .setTimeout(30)
      .build()
      .toXDR();
    await expect(signXdrPayload(two)).rejects.toThrow(/single contract call/i);
    expect(mockCeremonies).toHaveLength(0);
  });

  it('refuses a request whose only operation is not a contract call', async () => {
    const payment = new TransactionBuilder(new Account(DAPP_SOURCE, '9'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({ destination: RECIPIENT, asset: Asset.native(), amount: '1' }),
      )
      .setTimeout(30)
      .build()
      .toXDR();
    await expect(signXdrPayload(payment)).rejects.toThrow(/single contract call/i);
    expect(mockCeremonies).toHaveLength(0);
  });

  it('refuses a fee-bump, which wraps someone else’s transaction', async () => {
    const inner = new TransactionBuilder(new Account(DAPP_SOURCE, '9'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeContractFunction({ contract: TOKEN, function: 'transfer', args: TRANSFER_ARGS }),
      )
      .setTimeout(30)
      .build();
    inner.sign(FEE_PAYER);
    const bumped = TransactionBuilder.buildFeeBumpTransaction(
      FEE_PAYER,
      '1000',
      inner,
      Networks.TESTNET,
    ).toXDR();
    await expect(signXdrPayload(bumped)).rejects.toThrow(/fee-bump/i);
    expect(mockCeremonies).toHaveLength(0);
  });
});

// ── The network's fee ────────────────────────────────────────────────────────

describe('a network fee far above the usual', () => {
  // Of the 0.5 XLM that may be signed for, 0.01 is the offer to be taken quickly.
  const FAR_ABOVE = 'The network asks 0.51 XLM for this just now, far more than usual. Nothing was sent.';

  it.each([
    ['refused before the passkey', { recording: 4_900_001, enforce: 4_900_001 }, 0],
    ['refused by the spending account when only the signed call shows it', { recording: 4_900_000, enforce: 4_900_001 }, 1],
  ])('is %s', async (_how, asked, ceremonies) => {
    mockPassphrase = Networks.PUBLIC;
    asks = asked;
    await expect(signXdrPayload(dappTransaction())).rejects.toThrow(FAR_ABOVE);
    expect(mockCeremonies).toHaveLength(ceremonies);
  });

  it('is said when an app asks for the call, before anybody is asked to approve it, and not as if it were less later', async () => {
    mockPassphrase = Networks.PUBLIC;
    asks = { recording: 4_900_001, enforce: 4_900_001 };
    const said = 'The network fee of this call is above 0.5 XLM. Veil signs none that high, so nothing was sent.';
    const error = await readAskedCall(dappTransaction(), false).catch((thrown) => thrown);
    expect([error.message, say(error), errorMessage(error)]).toEqual([said, said, said]);
  });

  it('is not one of 0.5 XLM, and the test network has no limit', async () => {
    mockPassphrase = Networks.PUBLIC;
    asks = { recording: 4_900_000, enforce: 4_900_000 };
    expect((TransactionBuilder.fromXDR(await signXdrPayload(dappTransaction()), Networks.PUBLIC) as Transaction).fee).toBe('5000000');
    mockPassphrase = Networks.TESTNET;
    asks = { recording: 60_000_000, enforce: 60_000_000 };
    await expect(sign_()).resolves.toBeDefined();
  });
});

describe('the XLM for the fee', () => {
  // A wallet that nobody used for months has its entry brought back in the same call: about 0.07 XLM, with 0.01 offered.
  it('is looked for in the spending account before the passkey, as much as the network asks for this call', async () => {
    mockPassphrase = Networks.PUBLIC;
    asks = { recording: 703_500, enforce: 703_500 };
    mockFree = 803_499n;
    await expect(signXdrPayload(dappTransaction())).rejects.toThrow(`${FEE_PAYER.publicKey()} needs 803500 and has 803499`);
    expect(mockCeremonies).toHaveLength(0);
    mockFree = 803_500n;
    await expect(signXdrPayload(dappTransaction())).resolves.toEqual(expect.any(String));
  });
});

// ── What another app asks for ────────────────────────────────────────────────

describe('a call that another app asks for', () => {
  const OTHER = StrKey.encodeContract(Buffer.alloc(32, 0x77));
  const args = (amount: bigint, to = RECIPIENT) => [nativeToScVal(Address.fromString(WALLET)), nativeToScVal(Address.fromString(to)), nativeToScVal(amount, { type: 'i128' })];
  const call = (contract: string, fn: string, given: xdr.ScVal[], inside: xdr.SorobanAuthorizedInvocation[] = []) =>
    new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({ contractAddress: Address.fromString(contract).toScAddress(), functionName: fn, args: given }),
      ),
      subInvocations: inside,
    });
  /** The call the app asked for, with `inside` it what the network says it does with the wallet's approval. */
  const needs = (...inside: xdr.SorobanAuthorizedInvocation[]) => {
    const entry = recordingAuthEntry();
    entry.rootInvocation(call(TOKEN, 'transfer', TRANSFER_ARGS, inside));
    authEntriesOverride = [entry];
  };
  const native = Asset.native().contractId(Networks.TESTNET);

  it('is read whole: the calls inside it, and the money they take', async () => {
    needs(call(OTHER, 'deposit', args(7n), [call(native, 'transfer', args(25_000_000n, OTHER))]));
    const { details } = await readAskedCall(dappTransaction(), true);
    expect(details).toMatchObject({ operationType: 'contract', contractAddress: TOKEN, functionName: 'transfer', unexplained: true });
    expect(details.calls?.map(({ depth, contract, method }) => [depth, contract, method])).toEqual([
      [0, TOKEN, 'transfer'],
      [1, OTHER, 'deposit'],
      [2, native, 'transfer'],
    ]);
    expect(details.moves).toContainEqual({ does: 'move', amount: '2.5 XLM', from: WALLET, to: OTHER });
    expect(mockCeremonies).toHaveLength(0);
  });

  it('is signed when it still does what was read', async () => {
    needs(call(native, 'transfer', args(1n)));
    const { digest } = await readAskedCall(dappTransaction(), true);
    await expect(signXdrPayload(dappTransaction(), { connected: true, digest })).resolves.toEqual(expect.any(String));
    expect(mockCeremonies).toHaveLength(1);
  });

  it('is signed only as it was read', async () => {
    needs(call(native, 'transfer', args(1n)));
    const { digest } = await readAskedCall(dappTransaction(), true);
    needs(call(native, 'transfer', args(2n)));
    await expect(signXdrPayload(dappTransaction(), { connected: true, digest })).rejects.toThrow('changed while you were reading it');
    expect(mockCeremonies).toHaveLength(0);
  });

  describe('and has sent', () => {
    let sent: Transaction[];
    const hashOf = (tx: Transaction) => tx.hash().toString('hex');
    const taken = async (tx: Transaction) => ({ status: 'PENDING', hash: hashOf(tx) });
    const send = async (answer: (tx: Transaction) => Promise<unknown>) => {
      process.env['EXPO_PUBLIC_WC_PROJECT_ID'] = 'x';
      sent = [];
      jest.spyOn(SorobanRpc.Server.prototype, 'sendTransaction').mockImplementation((async (tx: Transaction) => (sent.push(tx), answer(tx))) as never);
      needs(call(native, 'transfer', args(1n)));
      const asked = dappTransaction();
      const { digest } = await readAskedCall(asked, true);
      await approveWalletConnectRequest({ id: 7, topic: 't', method: 'stellar_signAndSubmitXDR', params: { xdr: asked }, chainId: 'stellar:testnet', raw: null }, digest);
    };
    const refused = (name: string) => async () => ({ status: 'ERROR', errorResult: { result: () => ({ switch: () => ({ name }) }) } });
    const lookItUp = () => ({ id: 7, jsonrpc: '2.0', result: { txHash: hashOf(sent[0]) } });
    beforeEach(() => mockAnswer.mockReset());

    it.each([
      ['it was taken', taken],
      ['the answer to sending it is lost', async () => Promise.reject(new Error('Network request failed'))],
      ['its number is used, maybe by itself', refused('txBadSeq')],
    ])('is told by its hash when %s, because it may be in the ledger', async (_what, answer) => {
      await send(answer);
      expect(sent).toHaveLength(1);
      expect(mockAnswer.mock.calls).toEqual([[lookItUp()]]);
    });

    it('is told as refused only when it was', async () => {
      await expect(send(refused('txInsufficientBalance'))).rejects.toThrow();
      expect(mockAnswer.mock.calls).toEqual([[{ id: 7, jsonrpc: '2.0', error: { code: 5000, message: expect.any(String) } }]]);
    });

    it('is told by its hash also when the app could not be told at once', async () => {
      mockAnswer.mockRejectedValueOnce(new Error('Failed to publish payload'));
      await expect(send(taken)).rejects.toThrow('Failed to publish payload');
      expect(mockAnswer.mock.calls).toEqual([[lookItUp()], [lookItUp()]]);
    });
  });

  it.each([true, false])('is refused with a call of the wallet itself in it (connected: %s)', async (connected) => {
    needs(call(OTHER, 'claim', [], [call(WALLET, 'add_signer', [])]));
    await expect(readAskedCall(dappTransaction(), connected)).rejects.toThrow('This call would change your wallet itself');
    await expect(signXdrPayload(dappTransaction(), { connected, digest: '' })).rejects.toThrow('This call would change your wallet itself');
    expect(mockCeremonies).toHaveLength(0);
  });

  it('with an allowance is refused to a connected app, and shown whole for one on Veil’s own list', async () => {
    const allowance = [...args(10_000_000n, OTHER), xdr.ScVal.scvU32(LATEST_LEDGER + 10)];
    needs(call(native, 'approve', allowance));
    await expect(readAskedCall(dappTransaction(), true)).rejects.toThrow('would let a contract keep spending from your wallet later');
    // Opened in Veil, from its own list: the sheet names the contract and the amount.
    expect((await readAskedCall(dappTransaction(), false)).details.moves).toContainEqual({ does: 'allow', amount: '1 XLM', from: WALLET, to: OTHER });
  });
});
