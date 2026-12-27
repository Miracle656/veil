/**
 * Taking a name with the money of either account, from what there is to its end. The
 * network is played here, and so is the wallet's own signing. All between them is real.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Address, Keypair, Networks, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr, type Transaction } from '@stellar/stellar-sdk';

const mockSafe = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockSafe.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockSafe.set(key, value),
  deleteItemAsync: async (key: string) => void mockSafe.delete(key),
}));
const mockPrompt = jest.fn();
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPrompt(), assertWithPrf: jest.fn() }));
const mockMake = jest.fn();
jest.mock('../../lib/deployWallet', () => ({ deployWalletIfNeeded: (...args: unknown[]) => mockMake(...args) }));
const mockAsWallet = jest.fn();
jest.mock('../../lib/contractInvoke', () => ({ ...jest.requireActual('../../lib/contractInvoke'), invokeAsWallet: (...args: unknown[]) => mockAsWallet(...args) }));

import { hydrateNetwork, setNetwork } from '../../lib/network';
import { PasskeyCeremonyError } from '../../lib/passkeyOutcome';
import { WRONG_PLATFORM_ERROR_MESSAGE } from '../../lib/platformLimitation';
import { namesContractId } from '../../lib/veilIans';
import { deviceStore } from '../../shared/lib/deviceStore';
import { getUsdcIssuer } from '../../shared/lib/network';
import { FAILED_MESSAGE } from '../../shared/lib/txFailed';
import { UnconfirmedTransactionError } from '../../shared/lib/txUnconfirmed';
import { settleOrder } from '../orderPay';
import { NO_ANSWER, SOMETHING_WRONG } from '../say';
import { NAME_IN_DOUBT, buyerOf, readNameMoney, takeName, tooLittle } from '../takeName';
import { catchAll } from '../testing/http';
import { sentTrade } from '../unconfirmed';

const HASH = 'a'.repeat(64);
const LATER = 9_999_999_999;
const PRICE = 50_000_000n;
const me = Keypair.random();
const wallet = StrKey.encodeContract(Buffer.alloc(32, 7));
const deploy = jest.fn();

/** USDC in each account, and the XLM that is free. Null: nobody answers for it. `inOffers`: what open offers hold of the spending account's. */
let has: { wallet: string | null; spending: string | null; xlm: number; inOffers?: number };
/** Whether the spending account is on Stellar. */
let opened: boolean;
/** What the registry asks for the name, for all its years. Null: no answer. */
let asks: bigint | null;
/** What the network asks for the call, or what it has against it, when it is only tried. */
let tried: { fee: number } | { error: string };
/** Where the wallet's passkey belongs, as it was made. Null: it was never used. */
let origin: string | null;
/** What becomes of what is sent. Null: no answer. */
let end: 'SUCCESS' | 'FAILED' | null;
/** How the node answers a call that is only tried. */
let simulating: (tx: Transaction) => unknown;
let sent: Transaction[];
/** What the phone had written down when something was sent. */
let written: unknown[];
let steps: string[];
let stop: () => void;

const kept = () => sentTrade('mainnet', me.publicKey(), 'name');
const base64 = (it: { toXDR(as: 'base64'): string }) => it.toXDR('base64');
const thousandths = { thresholds: Buffer.from([1, 0, 0, 0]), signers: [], homeDomain: '', inflationDest: null, flags: 0, numSubEntries: 0 };

/** The wallet's USDC, the registry's price, or the try of `register`. */
function simulated(tx: Transaction): unknown {
  const method = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract().functionName().toString();
  const inWallet = has.wallet === null ? null : BigInt(Number(has.wallet) * 1e7);
  const read = method === 'balance' ? inWallet : method === 'quote' ? asks : undefined;
  if (read === null) return { latestLedger: 1, error: 'no answer' };
  if (read === undefined && 'error' in tried) return { latestLedger: 1, error: tried.error };
  const fee = String('fee' in tried ? tried.fee : 0);
  const value = read === undefined ? xdr.ScVal.scvU32(9) : nativeToScVal(read, { type: 'i128' });
  return { latestLedger: 1, minResourceFee: fee, transactionData: base64(new SorobanDataBuilder().setResourceFee(fee).build()), events: [], results: [{ auth: [], xdr: base64(value) }] };
}

function entry(key: xdr.LedgerKey): xdr.LedgerEntryData | null {
  if (key.switch().name === 'account') {
    return xdr.LedgerEntryData.account(new xdr.AccountEntry({ ...thousandths, accountId: me.xdrAccountId(), balance: xdr.Int64.fromString('1'), seqNum: xdr.Int64.fromString('100') as never, ext: new xdr.AccountEntryExt(0) }));
  }
  if (origin === null) return null;
  const storage = [new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Origin')]), val: xdr.ScVal.scvBytes(Buffer.from(origin)) })];
  const val = xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32)), storage }));
  return xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({ ext: new xdr.ExtensionPoint(0), contract: new Address(wallet).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent(), val }));
}

function ended() {
  const result = end === 'SUCCESS' ? xdr.TransactionResultResult.txSuccess([]) : xdr.TransactionResultResult.txFailed([]);
  const meta = new xdr.TransactionMetaV3({ ext: new xdr.ExtensionPoint(0), txChangesBefore: [], operations: [], txChangesAfter: [], sorobanMeta: null });
  return {
    ...{ status: end, latestLedger: 1, latestLedgerCloseTime: '1', ledger: 1, createdAt: '1', applicationOrder: 1, feeBump: false },
    envelopeXdr: sent[0]?.toXDR(),
    resultXdr: base64(new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('1'), result, ext: new xdr.TransactionResultExt(0) })),
    resultMetaXdr: base64(new xdr.TransactionMeta(3, meta)),
  };
}

/** Stellar's node. Null: it does not answer. */
function node(method: string, { transaction, keys = [] }: { transaction?: string; keys?: string[] }): unknown {
  const tx = transaction ? (TransactionBuilder.fromXDR(transaction, Networks.PUBLIC) as Transaction) : null;
  if (method === 'simulateTransaction') return simulating(tx!);
  if (method === 'getLedgerEntries') {
    const found = entry(xdr.LedgerKey.fromXDR(keys[0], 'base64'));
    return { latestLedger: 1, entries: found ? [{ key: keys[0], xdr: base64(found), lastModifiedLedgerSeq: 1 }] : [] };
  }
  if (method === 'sendTransaction') {
    sent.push(tx!);
    written.push(kept());
    return end && { status: 'PENDING', hash: HASH, latestLedger: 1, latestLedgerCloseTime: '1' };
  }
  return end ? ended() : { status: 'NOT_FOUND', latestLedger: 1, latestLedgerCloseTime: '1' };
}

/** Horizon's page of the spending account. One line is on it: with its own two reserves, 1.5 XLM are locked. */
function page() {
  const line = { selling_liabilities: '0.0000000', buying_liabilities: '0.0000000' };
  const usdc = { ...line, asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: getUsdcIssuer(), balance: Number(has.spending).toFixed(7), selling_liabilities: (has.inOffers ?? 0).toFixed(7) };
  const balances = [usdc, { asset_type: 'native', balance: (1.5 + has.xlm).toFixed(7), ...line }];
  return { id: me.publicKey(), account_id: me.publicKey(), sequence: '100', subentry_count: 1, thresholds: {}, flags: {}, signers: [], data: {}, data_attr: {}, balances };
}

/** Horizon and the node. */
const stellar: Parameters<typeof catchAll>[0] = async ({ method, url, body }) => {
  if (url.includes(`/accounts/${me.publicKey()}`)) return has.spending === null ? { status: 504, body: '{}' } : opened ? { status: 200, body: JSON.stringify(page()) } : { status: 404, body: '{"status":404,"title":"Resource Missing"}' };
  if (method !== 'POST') return { status: 404, body: '{}' };
  const { id, method: name, params } = JSON.parse(body!);
  const result = node(name, params ?? {});
  return result ? { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id, result }) } : { status: 504, body: '{}' };
};

/** The wallet signs, and sends it: then it ends as `ends` says. */
const signs = (ends: () => unknown = () => HASH) => async (_contract: string, _method: string, _args: unknown, onSending: (it: object) => void) => {
  onSending({ hash: HASH, until: LATER });
  written.push(kept());
  return ends();
};
const throws = (error: Error) => () => {
  throw error;
};

beforeAll(async () => {
  await hydrateNetwork();
  await setNetwork('mainnet');
  mockSafe.set('veil_signer_secret_mainnet', me.secret());
  mockSafe.set('invisible_wallet_address_mainnet', wallet);
});
beforeEach(async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  await AsyncStorage.clear();
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  [has, tried, origin, end] = [{ wallet: '0', spending: '20', xlm: 0.6 }, { fee: 982_479 }, 'android:apk-key-hash:x', 'SUCCESS'];
  [opened, asks, simulating] = [true, PRICE, simulated];
  [sent, written, steps] = [[], [], []];
  mockPrompt.mockReset().mockResolvedValue(undefined);
  mockMake.mockReset().mockResolvedValue(undefined);
  mockAsWallet.mockReset().mockImplementation(signs());
  stop = catchAll(stellar);
});
afterEach(() => {
  stop();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const order = async (name = 'kestrel') => {
  const money = (await readNameMoney())!;
  return { ...money, buyer: buyerOf(money.buyers, PRICE)!, name, years: 1, price: PRICE };
};
const take = async (name?: string) => takeName(await order(name), deploy, ({ is }) => void steps.push(is));
const refused = (message: string) => ({ is: 'refused', message });
/** Nobody was asked for anything. */
const nothingAsked = () => {
  for (const never of [mockPrompt, mockMake, mockAsWallet]) expect(never).not.toHaveBeenCalled();
  expect(sent).toEqual([]);
};

describe('who pays', () => {
  it.each([
    ['0', '20', 'spending'],
    ['20', '0', 'wallet'],
    // As for a Veil-ian.
    ['20', '20', 'wallet'],
    ['4.99', '5', 'spending'],
    // An account that nobody answers for may have it. It is never one with nothing in it.
    [null, '20', 'spending'],
    [null, '4', 'wallet'],
    ['0', null, 'spending'],
  ])('with %s in the wallet and %s in the spending account: %s', async (inWallet, spending, payer) => {
    Object.assign(has, { wallet: inWallet, spending });
    const { buyer, ...money } = await order();
    expect(buyer).toMatchObject({ payer, address: payer === 'wallet' ? wallet : me.publicKey(), first: false });
    expect(tooLittle(money, PRICE)).toBeNull();
  });

  it('is a wallet that was never used only when the spending account cannot, since that payment costs more and ties it to this app', async () => {
    origin = null;
    Object.assign(has, { wallet: '20', spending: '5' });
    expect((await order()).buyer).toMatchObject({ payer: 'spending', first: false });
    for (const spending of ['4.99', null]) {
      Object.assign(has, { spending });
      expect((await order()).buyer).toMatchObject({ payer: 'wallet', first: true });
    }
  });

  it.each([
    ['3', '4', 'This costs 5 USDC. You have 3 in your wallet and 4 in your spending account, and one of them has to hold all of it.'],
    ['1.25', '0', 'This costs 5 USDC. You have 1.25 in your wallet and 0 in your spending account.'],
  ])('nobody with %s and %s, and it says how much is where', async (inWallet, spending, words) => {
    Object.assign(has, { wallet: inWallet, spending });
    expect(tooLittle(await order(), PRICE)).toBe(words);
  });

  it('is never a wallet that only the website can sign for, and it says where that money can be moved', async () => {
    Object.assign(has, { wallet: '20', spending: '2.5' });
    origin = 'https://app.useveilapp.xyz';
    const money = await order();
    expect(money.buyers).toMatchObject([{ payer: 'spending' }]);
    expect(tooLittle(money, PRICE)).toBe('This costs 5 USDC. You have 2.5 in your spending account. The 20 USDC in your wallet can only be moved on the website.');
    has.wallet = '0';
    expect(tooLittle(await order(), PRICE)).toBe('This costs 5 USDC. You have 2.5 in your spending account.');
  });

  it.each([
    ['hangs', () => new Promise<never>(() => {})],
    ['cannot be reached', () => Promise.reject(new Error('Network Error'))],
  ])('when the network %s, it waits ten seconds at most, and says of no wallet that it was never used', async (_, network) => {
    const shown = await order();
    // A phone that has not noted that this wallet was used.
    await AsyncStorage.clear();
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    stop();
    stop = catchAll(network);
    const read = readNameMoney();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await read).toMatchObject({ buyers: [{ payer: 'wallet', usdc: null, first: null }, { payer: 'spending', usdc: null }] });
    // Horizon alone is silent when the button is pressed.
    stop();
    stop = catchAll((asked) => (asked.url.includes('/accounts/') ? network() : stellar(asked)));
    const ended = takeName(shown, deploy, () => {});
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await ended).toEqual(refused(NO_ANSWER));
    nothingAsked();
  });
});

describe('the spending account pays', () => {
  it('after the passkey, by its own signature, and what is sent is written down just before', async () => {
    expect(await take()).toMatchObject({ is: 'sent', hash: sent[0].hash().toString('hex') });
    expect(steps).toEqual(['checking', 'passkey', 'sending', 'sending', 'sent']);
    expect(sent).toHaveLength(1);
    expect(written).toMatchObject([{ hash: sent[0].hash().toString('hex'), what: 'kestrel' }]);
    expect(kept()).toBeNull();
    const call = (sent[0].operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract();
    expect([Address.fromScAddress(call.contractAddress()).toString(), call.functionName().toString()]).toEqual([namesContractId(), 'register']);
    // It pays, and the name is its own.
    expect(call.args().map((one) => scValToNative(one))).toEqual([me.publicKey(), 'kestrel', 1]);
    expect(sent[0].source).toBe(me.publicKey());
    for (const never of [mockAsWallet, mockMake]) expect(never).not.toHaveBeenCalled();
  });

  it('and takes no other name while nobody knows what became of the last one', async () => {
    end = null;
    expect(await take()).toMatchObject({ is: 'unknown', hash: sent[0].hash().toString('hex') });
    mockPrompt.mockClear();
    expect(await take()).toEqual(refused(NAME_IN_DOUBT));
    expect(await take('osprey')).toEqual(refused(NAME_IN_DOUBT));
    expect(mockPrompt).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    end = 'SUCCESS';
    expect(await settleOrder('name')).toMatchObject({ is: 'went-through', orderId: 'kestrel' });
  });
});

describe('the wallet pays', () => {
  beforeEach(() => Object.assign(has, { wallet: '20', spending: '0' }));

  it('and is made first, in the same press, when it was never used', async () => {
    origin = null;
    expect((await order()).buyer).toMatchObject({ payer: 'wallet', first: true });
    mockMake.mockImplementation(async () => expect(mockAsWallet).not.toHaveBeenCalled());
    expect(await take()).toMatchObject({ is: 'sent', hash: HASH });
    expect(mockMake).toHaveBeenCalledWith(deploy, wallet);
    const [contract, method, args] = mockAsWallet.mock.calls[0];
    expect([contract, method]).toEqual([namesContractId(), 'register']);
    expect(args.map((one: xdr.ScVal) => scValToNative(one))).toEqual([wallet, 'kestrel', 1]);
    expect(steps).toEqual(['checking', 'passkey', 'sending', 'sent']);
    expect(written).toMatchObject([{ hash: HASH, what: 'kestrel' }]);
    expect(kept()).toBeNull();
    // Its own passkey approves it, so nothing else asks for one.
    expect(mockPrompt).not.toHaveBeenCalled();
  });

  it('and is not made twice: once it is, only the name itself needs XLM, whatever became of that press', async () => {
    [origin, has.xlm] = [null, 0.24];
    const shown = await order();
    mockMake.mockImplementation(async () => void ([origin, has.xlm] = ['android:apk-key-hash:x', 0.17]));
    mockAsWallet.mockRejectedValueOnce(new Error('timeout of 0ms exceeded'));
    expect(await takeName(shown, deploy, () => {})).toEqual(refused(NO_ANSWER));
    mockAsWallet.mockRejectedValueOnce(new PasskeyCeremonyError('cancelled', 'closed'));
    expect((await takeName(shown, deploy, () => {})).is).toBe('cancelled');
    expect((await takeName(shown, deploy, () => {})).is).toBe('sent');
  });

  it('and is not made before the person was told what a first payment does', async () => {
    origin = null;
    const { buyer, ...shown } = await order();
    const pressed = await takeName({ ...shown, buyer: { ...buyer, first: null } }, deploy, () => {});
    expect(pressed).toEqual(refused('This is the first payment out of your wallet, and it does more than was shown. Look at it again, then try once more.'));
    nothingAsked();
    origin = 'android:apk-key-hash:x';
    expect((await takeName({ ...shown, buyer: { ...buyer, first: null } }, deploy, () => {})).is).toBe('sent');
  });

  it('and keeps nothing of one that was refused or never sent, but holds up the next one when its answer is lost', async () => {
    mockAsWallet.mockImplementationOnce(signs(throws(new Error('Transaction failed: FAILED'))));
    expect(await take()).toEqual(refused(FAILED_MESSAGE));
    mockAsWallet.mockRejectedValueOnce(new PasskeyCeremonyError('cancelled', 'closed'));
    expect((await take()).is).toBe('cancelled');
    expect(await settleOrder('name')).toEqual({ is: 'nothing' });

    mockAsWallet.mockImplementationOnce(signs(throws(new UnconfirmedTransactionError('no answer', HASH, LATER))));
    end = null;
    expect(await take()).toMatchObject({ is: 'unknown', hash: HASH });
    expect(await take()).toEqual(refused(NAME_IN_DOUBT));
    expect(mockAsWallet).toHaveBeenCalledTimes(3);
  });
});

it('a second press while the first is on its way pays nothing', async () => {
  const ordered = await order();
  const ends = await Promise.all([1, 2].map(() => takeName(ordered, deploy, () => {})));
  expect(ends.map(({ is }) => is).sort()).toEqual(['refused', 'sent']);
  expect(mockPrompt).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(1);
});

describe('before the passkey is asked for, it says', () => {
  const FEE = (needs: string, free: string) => `This needs about ${needs} XLM for the network fee, and your spending account has ${free} XLM to spend. Add some XLM to it first.`;

  it('that the fee cannot be paid, with both sums', async () => {
    has.xlm = 0.1081;
    expect(await take()).toEqual(refused(FEE('0.11', '0.1')));
    nothingAsked();
    // 0.0982479, and 0.01 for its place in a ledger.
    has.xlm = 0.1082479;
    expect((await take()).is).toBe('sent');
  });

  it('that a wallet needs more, and most when it has to be made', async () => {
    // The look at the passkey takes 0.002 more, and the making 0.1.
    Object.assign(has, { wallet: '20', spending: '0', xlm: 0.11 });
    expect(await take()).toEqual(refused(FEE('0.12', '0.11')));
    [origin, has.xlm] = [null, 0.21];
    await AsyncStorage.clear();
    expect(await take()).toEqual(refused(FEE('0.22', '0.21')));
    nothingAsked();
    has.xlm = 0.2102479;
    expect((await take()).is).toBe('sent');
  });

  it('that the spending account is not on Stellar yet, with the 1 XLM that stays in it', async () => {
    Object.assign(has, { wallet: '20', spending: '0' });
    [origin, opened] = [null, false];
    expect(await take()).toEqual(refused('Your spending account is not on Stellar yet. Send it at least 1.22 XLM first: 1 XLM always stays in it, and this needs about 0.22 XLM for the network fee.'));
    nothingAsked();
  });

  it('that the price is another one by now', async () => {
    const shown = await order();
    asks = PRICE + 10_000_000n;
    expect(await takeName(shown, deploy, () => {})).toEqual(refused('The price has changed since it was shown, so nothing was paid. Look at it again, then try once more.'));
    asks = null;
    expect(await takeName(shown, deploy, () => {})).toEqual(refused(NO_ANSWER));
    nothingAsked();
  });

  it('that open offers hold the USDC, when they do', async () => {
    has.inOffers = 15.01;
    tried = { error: 'HostError: Error(Contract, #10)' };
    expect(await take()).toEqual(refused('Some of the USDC in your spending account is held by your open offers, and the rest is not enough for this.'));
    // Enough is left, or there are none: then the node has not heard of the money yet.
    for (const inOffers of [15, 0]) {
      has.inOffers = inOffers;
      expect(await take()).toEqual(refused(SOMETHING_WRONG));
    }
    nothingAsked();
  });

  it('that the money has gone since it was shown, or that nobody answered', async () => {
    const shown = await order();
    has.spending = '2.5';
    expect(await takeName(shown, deploy, () => {})).toEqual(refused('This costs 5 USDC, and your spending account has 2.5.'));
    has.spending = null;
    expect(await takeName(shown, deploy, () => {})).toEqual(refused(NO_ANSWER));
    nothingAsked();
  });

  it.each([
    [9, 'Somebody took this name a moment ago, so you did not pay for it.'],
    [7, 'Veil keeps this name back, so nobody can take it.'],
    [12, SOMETHING_WRONG],
  ])('why the network would not take it (%i), without its number', async (number, words) => {
    tried = { error: `HostError: Error(Contract, #${number})\n\nEvent log (newest first):` };
    expect(await take()).toEqual(refused(words));
    nothingAsked();
  });
});

describe('after the passkey', () => {
  const TAKEN = refused('Somebody took this name a moment ago, so you did not pay for it.');

  it('somebody else can have been quicker, whoever pays', async () => {
    mockPrompt.mockImplementation(async () => void (tried = { error: 'HostError: Error(Contract, #9)' }));
    expect(await take()).toEqual(TAKEN);
    tried = { fee: 982_479 };
    Object.assign(has, { wallet: '20', spending: '0' });
    mockAsWallet.mockImplementation(async () => {
      tried = { error: 'HostError: Error(Contract, #9)' };
      throw new Error('Re-simulation (enforce mode) failed: HostError: Error(Contract, #9)');
    });
    expect(await take()).toEqual(TAKEN);
    expect(sent).toEqual([]);
  });

  it('and when nobody answers for the spending account any more, its number is still the registry’s', async () => {
    mockPrompt.mockImplementation(async () => {
      tried = { error: 'HostError: Error(Contract, #9)' };
      simulating = (tx) => {
        simulating = () => null;
        return simulated(tx);
      };
    });
    expect(await take()).toEqual(TAKEN);
  });

  it.each([
    `Transaction ${'c'.repeat(64)} not confirmed after 30 attempts`,
    'Deploy failed to simulate: transaction too large (factory CCZ3JLRE…, via mainnet.sorobanrpc.com, 1240-character envelope)',
    'The network rejected this transaction (tx_soroban_invalid).',
    'Transaction rejected: unknown error',
    'database or disk is full (code 13 SQLITE_FULL)',
    "Call to function 'ExpoSecureStore.getValueWithKeyAsync' has been rejected. Caused by: Could not decrypt the value",
  ])('no code reaches the person: %s', async (text) => {
    Object.assign(has, { wallet: '20', spending: '0' });
    mockMake.mockRejectedValueOnce(new Error(text));
    // Words, and nothing else.
    expect(await take()).toEqual(refused(expect.stringMatching(/^[A-Z][a-zA-Z ,.']+[.]$/) as never));
  });

  it('what failed in a ledger is said without its code, and is let go of', async () => {
    end = 'FAILED';
    expect(await take()).toEqual(refused(FAILED_MESSAGE));
    expect(kept()).toBeNull();
  });

  it('only a wallet is told that its passkey was not accepted, or that it belongs to the website', async () => {
    Object.assign(has, { wallet: '20', spending: '0' });
    const fails = (text: string) => mockAsWallet.mockRejectedValueOnce(new Error(text));
    fails('Re-simulation (enforce mode) failed: HostError: Error(Auth, InvalidAction)');
    expect(await take()).toEqual(refused("The wallet's passkey signature wasn't accepted for this transaction. Try again."));
    fails('Re-simulation (enforce mode) failed: HostError: Error(Contract, #9)');
    expect(await take()).toEqual(refused(WRONG_PLATFORM_ERROR_MESSAGE));

    Object.assign(has, { wallet: '0', spending: '20' });
    mockPrompt.mockImplementation(async () => void (tried = { error: 'HostError: Error(Auth, InvalidAction)' }));
    expect(await take()).toEqual(refused(SOMETHING_WRONG));
    expect(sent).toEqual([]);
  });
});
