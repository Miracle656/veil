/**
 * What somebody lent in the old Earn tab, in an asset that Yield does not lend: XLM in
 * Fixed V2, on mainnet. It is real money, so it has to be seen and to come out.
 */
import { Keypair, Networks, TransactionBuilder, Account, Address, Contract, nativeToScVal, xdr } from '@stellar/stellar-sdk';

const mockKey = Keypair.random();
const mockOld = jest.fn();
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockKey.publicKey() }));
jest.mock('../../lib/walletStore', () => ({
  getWalletAddress: async () => null,
  getSignerSecret: async () => mockKey.secret(),
  getRetiredFeePayerSecrets: async () => mockOld(),
  getPasskeyId: async () => 'AAAA',
  getPasskeyPublicKey: async () => `04${'11'.repeat(64)}`,
}));
const mockPrompt = jest.fn(async () => {});
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPrompt(), assertWithPrf: jest.fn() }));
const mockSend = jest.fn();
jest.mock('../../shared/lib/sorobanTx', () => ({ ...jest.requireActual('../../shared/lib/sorobanTx'), signAndSubmitSorobanXdr: (...args: unknown[]) => mockSend(...args) }));
const mockLoad = jest.fn();
const mockBuild = jest.fn();
jest.mock('../../shared/lib/blend', () => ({
  ...jest.requireActual('../../shared/lib/blend'),
  loadPool: (...args: unknown[]) => mockLoad(...args),
  buildBlendSubmit: (...args: unknown[]) => mockBuild(...args),
}));
const mockHolds = jest.fn();
jest.mock('../../shared/lib/yield/units', () => ({ ...jest.requireActual('../../shared/lib/yield/units'), tokenBalance: (...args: unknown[]) => mockHolds(...args) }));
const mockFunds = jest.fn();
jest.mock('../../shared/lib/yield/spending', () => ({ ...jest.requireActual('../../shared/lib/yield/spending'), readSpendingFunds: (...args: unknown[]) => mockFunds(...args) }));

import { hydrateNetwork, setNetwork } from '../../lib/network';
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC, MAINNET_XLM_CONTRACT } from '../../shared/lib/yield/mainnet';
import { UnconfirmedTransactionError } from '../../shared/lib/txUnconfirmed';
import { readLentBefore, takeOutLentBefore } from '../lentBefore';
import { quotePutIn, readYield } from '../yield';

const HASH = 'ab'.repeat(32);
const XLM = 10_000_000n;
const told = jest.fn();

/** A pool with these reserves, and what the person has supplied to each. */
const poolWith = (reserves: Record<string, { held: bigint; supplied?: bigint; borrowed?: bigint }>) => ({
  reserves: new Map(Object.entries(reserves).map(([assetId, { supplied = 1_000n * XLM, borrowed = 0n }]) => [assetId, { assetId, totalSupply: () => supplied, totalLiabilities: () => borrowed }])),
  loadUser: async () => ({ getSupply: ({ assetId }: { assetId: string }) => reserves[assetId].held }),
});
/** The transaction as Blend's SDK would build it, assembled: the source account's own authorisation, and nothing else. */
const built = ({ poolId, sourceAddress, toAddress = sourceAddress, fee = '600000', requests: [request] }: { poolId: string; sourceAddress: string; toAddress?: string; fee?: string; requests: { address: string; amount: bigint; request_type: number }[] }) => {
  const person = new Address(sourceAddress).toScVal();
  const op = new Contract(poolId).call(
    'submit', person, person, new Address(toAddress).toScVal(),
    nativeToScVal([{ address: new Address(request.address), amount: request.amount, request_type: request.request_type }], { type: { address: ['symbol', 'address'], amount: ['symbol', 'i128'], request_type: ['symbol', 'u32'] } } as never),
  );
  return new TransactionBuilder(new Account(sourceAddress, '1'), { fee, networkPassphrase: Networks.PUBLIC }).addOperation(op).setTimeout(60).build().toXDR();
};

beforeAll(async () => {
  await hydrateNetwork();
  await setNetwork('mainnet');
});
beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  for (const mock of [mockLoad, mockSend, mockBuild, mockHolds, mockFunds, told]) mock.mockReset();
  mockPrompt.mockReset().mockResolvedValue(undefined);
  mockHolds.mockResolvedValue(null);
  mockOld.mockReset().mockResolvedValue([]);
  mockFunds.mockResolvedValue({ canHold: false, usdc: 0n, xlm: 5n * XLM });
  mockBuild.mockImplementation(async (args) => built(args));
  mockSend.mockResolvedValue(HASH);
  mockLoad.mockImplementation(async (id: string) =>
    id === BLEND_FIXED_V2.id
      ? poolWith({ [MAINNET_XLM_CONTRACT]: { held: 31n * XLM }, [MAINNET_USDC.contract]: { held: 4n * XLM } })
      : poolWith({ [MAINNET_XLM_CONTRACT]: { held: 0n }, [MAINNET_USDC.contract]: { held: 0n } }),
  );
});
afterEach(() => jest.restoreAllMocks());

const one = async () => (await readLentBefore()).lent[0];

it('finds XLM in the pool the old tab used, and leaves USDC to Yield, which has it already', async () => {
  const { lent, unread } = await readLentBefore();
  expect(mockLoad.mock.calls.map(([id]) => id).sort()).toEqual([BLEND_FIXED_V21.id, BLEND_FIXED_V2.id].sort());
  expect(unread).toEqual([]);
  expect(lent).toEqual([
    { network: 'mainnet', account: mockKey.publicKey(), pool: BLEND_FIXED_V2.id, poolName: 'Fixed V2', asset: MAINNET_XLM_CONTRACT, code: 'XLM', held: 31n * XLM, now: 31n * XLM },
  ]);
});

it('says which pool did not answer, and never that nothing is there', async () => {
  mockLoad.mockImplementation(async (id: string) => {
    if (id === BLEND_FIXED_V2.id) throw new Error('timeout');
    return poolWith({ [MAINNET_XLM_CONTRACT]: { held: 0n } });
  });
  expect(await readLentBefore()).toEqual({ lent: [], unread: ['Fixed V2'] });
});

it('takes all of it out, with one passkey, to the person’s own account', async () => {
  const ended = await takeOutLentBefore(await one(), told);
  expect(ended).toMatchObject({ is: 'sent', hash: HASH, network: 'mainnet', value: { amount: 31n * XLM, left: 0n } });
  expect(mockPrompt).toHaveBeenCalledTimes(1);
  // Asked for more than there is, so that no interest is left behind: the pool pays what there is.
  expect(mockBuild.mock.calls[0][0]).toMatchObject({
    poolId: BLEND_FIXED_V2.id,
    sourceAddress: mockKey.publicKey(),
    fromAddress: mockKey.publicKey(),
    toAddress: mockKey.publicKey(),
    spenderAddress: mockKey.publicKey(),
    requests: [{ request_type: 1, address: MAINNET_XLM_CONTRACT, amount: 62n * XLM }],
  });
  expect(mockSend.mock.calls[0][0]).toMatchObject({ signerSecret: mockKey.secret(), networkPassphrase: Networks.PUBLIC });
});

it('signs only the transaction that was shown', async () => {
  await takeOutLentBefore(await one(), told);
  const { check } = mockSend.mock.calls[0][0];
  const other = built({ poolId: BLEND_FIXED_V2.id, sourceAddress: Keypair.random().publicKey(), requests: [{ address: MAINNET_XLM_CONTRACT, amount: 62n * XLM, request_type: 1 }] });
  expect(() => check(TransactionBuilder.fromXDR(other, Networks.PUBLIC))).toThrow('was not the one shown');
  const auth = (text: string) => {
    const tx = TransactionBuilder.fromXDR(text, Networks.PUBLIC) as never as { operations: { func: xdr.HostFunction; auth: unknown[] }[] };
    const call = tx.operations[0].func.invokeContract();
    tx.operations[0].auth = [
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call), subInvocations: [] }),
      }),
    ];
    return tx;
  };
  const shown = await mockBuild.mock.results[0].value;
  expect(() => check(auth(shown))).not.toThrow();
  const [given] = mockBuild.mock.calls[0];
  expect(() => check(auth(built({ ...given, fee: '50000001' })))).toThrow('The network asks 5.01 XLM for this just now, far more than usual.');
});

it('takes what the pool can pay when most of it is lent out, and says what stays', async () => {
  mockLoad.mockImplementation(async () => poolWith({ [MAINNET_XLM_CONTRACT]: { held: 31n * XLM, supplied: 100n * XLM, borrowed: 90n * XLM } }));
  const lent = await one();
  expect(lent.held).toBe(31n * XLM);
  expect(lent.now).toBeLessThan(10n * XLM);
  expect(lent.now).toBeGreaterThan(9n * XLM);
  const ended = await takeOutLentBefore(lent, told);
  expect(ended).toMatchObject({ is: 'sent', value: { amount: lent.now, left: 31n * XLM - lent.now } });
  expect(mockBuild.mock.calls[0][0].requests[0].amount).toBe(lent.now);
});

it('asks for no passkey when nothing can come out, or when there is no XLM for the fee', async () => {
  const lent = await one();
  mockLoad.mockImplementation(async () => poolWith({ [MAINNET_XLM_CONTRACT]: { held: 31n * XLM, supplied: 100n * XLM, borrowed: 100n * XLM } }));
  expect(await takeOutLentBefore(lent, told)).toMatchObject({ is: 'refused', message: expect.stringContaining('lent out just now') });
  mockLoad.mockImplementation(async () => poolWith({ [MAINNET_XLM_CONTRACT]: { held: 0n } }));
  expect(await takeOutLentBefore(lent, told)).toMatchObject({ is: 'refused', message: expect.stringContaining('Nothing of yours') });
  mockLoad.mockImplementation(async () => poolWith({ [MAINNET_XLM_CONTRACT]: { held: 31n * XLM } }));
  mockFunds.mockResolvedValue({ canHold: false, usdc: 0n, xlm: 10n });
  expect(await takeOutLentBefore(lent, told)).toMatchObject({ is: 'refused', message: expect.stringContaining('XLM free') });
  expect(mockPrompt).not.toHaveBeenCalled();
  expect(mockSend).not.toHaveBeenCalled();
});

describe('what an old spending account lent', () => {
  const old = Keypair.random();
  const lentByOld = () =>
    mockLoad.mockImplementation(async (id: string) => ({
      ...poolWith({ [MAINNET_XLM_CONTRACT]: { held: 0n }, [MAINNET_USDC.contract]: { held: 0n } }),
      loadUser: async (who: string) => ({ getSupply: ({ assetId }: { assetId: string }) => (id === BLEND_FIXED_V2.id && who === old.publicKey() && assetId === MAINNET_XLM_CONTRACT ? 20n * XLM : 0n) }),
    }));

  it('is found with the key this phone kept, and comes out to the account in use, which pays the fee', async () => {
    mockOld.mockResolvedValue([old.secret()]);
    lentByOld();
    const lent = await one();
    expect(lent).toMatchObject({ account: mockKey.publicKey(), owner: old.publicKey(), code: 'XLM', held: 20n * XLM });
    expect(await takeOutLentBefore(lent, told)).toMatchObject({ is: 'sent' });
    expect(mockBuild.mock.calls[0][0]).toMatchObject({ sourceAddress: old.publicKey(), fromAddress: old.publicKey(), spenderAddress: old.publicKey(), toAddress: mockKey.publicKey() });
    expect(mockSend.mock.calls[0][0]).toMatchObject({ signerSecret: old.secret(), sponsorSecret: mockKey.secret() });

    const { check } = mockSend.mock.calls[0][0];
    const withAuth = (toAddress: string, fee?: string) => {
      const tx = TransactionBuilder.fromXDR(built({ poolId: BLEND_FIXED_V2.id, sourceAddress: old.publicKey(), toAddress, fee, requests: [{ address: MAINNET_XLM_CONTRACT, amount: 40n * XLM, request_type: 1 }] }), Networks.PUBLIC) as never as { operations: { func: xdr.HostFunction; auth: unknown[] }[] };
      const call = tx.operations[0].func.invokeContract();
      const rootInvocation = new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call), subInvocations: [] });
      tx.operations[0].auth = [new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation })];
      return tx;
    };
    expect(() => check(withAuth(mockKey.publicKey()))).not.toThrow();
    expect(() => check(withAuth(old.publicKey()))).toThrow('was not the one shown');
    expect(() => check(withAuth(mockKey.publicKey(), '50000001'))).toThrow('The network asks 5.01 XLM for this just now, far more than usual.');
  });

  it('is not called nothing when the kept keys could not be read', async () => {
    mockOld.mockRejectedValue(new Error('no'));
    lentByOld();
    expect(await readLentBefore()).toEqual({ lent: [], unread: [expect.stringContaining('old spending account')] });
  });
});

it('that is not confirmed is not known, never refused', async () => {
  mockSend.mockRejectedValue(new UnconfirmedTransactionError('timed out', HASH, 1_900_000_000));
  expect(await takeOutLentBefore(await one(), told)).toMatchObject({ is: 'unknown', hash: HASH });
});

it('and the USDC the old tab lent there is a place of Yield, to take out of only', async () => {
  const reserve = { assetId: MAINNET_USDC.contract, totalSupply: () => 1_000n * XLM, totalLiabilities: () => 0n, estSupplyApy: 0.05, getUtilizationFloat: () => 0 };
  mockLoad.mockImplementation(async (id: string) => ({
    metadata: { status: id === BLEND_FIXED_V2.id ? 2 : 1 },
    reserves: new Map([[reserve.assetId, reserve]]),
    loadUser: async () => ({ getSupply: () => (id === BLEND_FIXED_V2.id ? 4n * XLM : 0n), getSupplyBTokens: () => 0n }),
  }));
  const now = await readYield();
  const old = now.places.find(({ name }) => name === 'Fixed V2')!;
  expect(old).toMatchObject({ held: 4n * XLM, venue: { takeOutOnly: true } });
  expect(old.closed).not.toBeNull();
  expect(quotePutIn({ now: old, all: now, typed: '2' })).toMatchObject({ ok: false });
});
