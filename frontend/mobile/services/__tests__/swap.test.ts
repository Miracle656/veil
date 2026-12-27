/** Swap: only what was shown is signed, and one whose answer got lost is not made again before it is known. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { gunzipSync } from 'zlib';

import { Account, Address, Asset, Contract, Keypair, Memo, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr, type Transaction } from '@stellar/stellar-sdk';

const mockSafe = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockSafe.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockSafe.set(key, value),
  deleteItemAsync: async (key: string) => void mockSafe.delete(key),
}));
jest.mock('../../lib/passkey', () => ({ requirePasskey: async () => {}, assertWithPrf: jest.fn() }));
const mockQuote = jest.fn();
const mockBuild = jest.fn();
jest.mock('@soroswap/sdk', () => {
  // Read when lib/soroswap.ts loads, which asks for this first.
  process.env['EXPO_PUBLIC_SOROSWAP_API_KEY'] = 'x';
  return {
  SoroswapSDK: class {
    quote = (asked: unknown) => mockQuote(asked);
    build = (asked: unknown) => mockBuild(asked);
  },
  SupportedNetworks: { TESTNET: 'testnet', MAINNET: 'mainnet' },
  SupportedProtocols: {},
  TradeType: { EXACT_IN: 'EXACT_IN' },
  };
});

import { hydrateNetwork, setNetwork } from '../../lib/network';
import { deviceStore } from '../../shared/lib/deviceStore';
import * as swapping from '../swap';
import { checkSwap } from '../swapCheck';
import { catchAll } from '../testing/http';

const me = Keypair.random();
const other = Keypair.random().publicKey();
const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const [xlm, usdc] = [{ code: 'XLM', issuer: null }, { code: 'USDC', issuer: ISSUER }];
const real = new Asset('USDC', ISSUER);
const pays = 100_000_000n;
const GETS = 20_000_000n;
const LEAST = 19_900_000n;

let posted: Transaction[];
/** What Horizon says when one is sent: null is no answer at all. */
let answer: number | null;
/** What a node says when one is looked up. */
let node: string | null;
let stop: () => void;
beforeAll(async () => {
  await hydrateNetwork();
  await setNetwork('mainnet');
  mockSafe.set('veil_signer_secret_mainnet', me.secret());
});
beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  for (const mock of [mockQuote, mockBuild]) mock.mockReset();
  [posted, answer, node] = [[], 200, null];
  const line = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, balance: '10.0', limit: '1000000', selling_liabilities: '0', buying_liabilities: '0' };
  const account = { id: me.publicKey(), account_id: me.publicKey(), sequence: '100', subentry_count: 1, thresholds: {}, flags: {}, signers: [], data: {}, data_attr: {}, balances: [line, { asset_type: 'native', balance: '5000.0', selling_liabilities: '0', buying_liabilities: '0' }] };
  stop = catchAll(async ({ method, url, body }) => {
    if (method === 'POST' && url.endsWith('/transactions')) {
      const tx = TransactionBuilder.fromXDR(new URLSearchParams(body ?? '').get('tx')!, Networks.PUBLIC) as Transaction;
      posted.push(tx);
      if (answer === null) throw new Error('Network Error');
      return { status: answer, body: JSON.stringify({ hash: tx.hash().toString('hex') }) };
    }
    if (url.includes('/accounts/')) return { status: 200, body: JSON.stringify(account) };
    if (url.includes('/operations')) return { status: 200, body: '{"_embedded":{"records":[]}}' };
    const asked = (body?.startsWith('{') ? JSON.parse(body) : {}) as { id?: number; method?: string };
    if (asked.method === 'getTransaction' && node) return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: asked.id, result: { status: node, latestLedgerCloseTime: String(Math.floor(Date.now() / 1000) + 600) } }) };
    return { status: 404, body: '{"status":404}' };
  });
});
afterEach(() => {
  stop();
  jest.restoreAllMocks();
});

const nothing = () => {};
const quoteOf = (out: bigint, slippage = 50) => ({ assetIn: '', assetOut: '', amountIn: pays, amountOut: out, otherAmountThreshold: (out * BigInt(10_000 - slippage)) / 10_000n, priceImpactPct: '0', routePlan: [], platform: 'sdex' });
const price = (ttl = Date.now() + 30_000): swapping.Price => ({
  network: 'mainnet', account: me.publicKey(), from: xlm, to: usdc, pays, gets: GETS, least: LEAST, at: Date.now(), costs: 0, warn: null, refuse: null, fee: '', exchangeFee: '0.01 XLM, in the price', kept: 100_000n, veilFee: null, first: false,
  raw: { amountOut: `${GETS}`, path: [], protocols: [], rawQuote: quoteOf(GETS) as never, ttl },
});
const classic = (...operations: xdr.Operation[]) => {
  const builder = new TransactionBuilder(new Account(me.publicKey(), '100'), { fee: '100', networkPassphrase: Networks.PUBLIC });
  operations.forEach((one) => builder.addOperation(one));
  return builder.addMemo(Memo.text('SoroswapAggregator')).setTimeout(60).build();
};
const exchange = (change: Partial<Parameters<typeof Operation.pathPaymentStrictSend>[0]> = {}) =>
  Operation.pathPaymentStrictSend({ destination: me.publicKey(), sendAsset: Asset.native(), sendAmount: '10', destAsset: real, destMin: '1.99', path: [], ...change });
const builds = (tx: Transaction) => mockBuild.mockResolvedValue({ xdr: tx.toXDR() });

describe('only the swap that was shown is signed', () => {
  it('the swap that was shown is made', async () => {
    builds(classic(exchange()));
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'sent' });
    expect(posted).toHaveLength(1);
  });

  it.each([
    ['a payment to somebody else', [Operation.payment({ destination: other, asset: Asset.native(), amount: '4990' })]],
    ['another receiver', [exchange({ destination: other })]],
    ['more is paid', [exchange({ sendAmount: '10.0000001' })]],
    ['another coin of the same name', [exchange({ destAsset: new Asset('USDC', other) })]],
    ['less may come back', [exchange({ destMin: '1.98' })]],
    ['something more beside it', [exchange(), Operation.payment({ destination: other, asset: Asset.native(), amount: '1' })]],
    ['on behalf of another account', [exchange({ source: other })]],
  ])('%s: it is not signed', async (_, operations) => {
    builds(classic(...operations));
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'refused', message: expect.stringContaining('not the one shown') });
    expect(posted).toHaveLength(0);
  });

  // Where Stellar's own exchange is the best way, Soroswap sends 99.9% of the sum through it and is paid the rest beside it.
  const fee = (change: Partial<Parameters<typeof Operation.payment>[0]> = {}) => Operation.payment({ destination: other, asset: Asset.native(), amount: '0.01', ...change });
  const most = exchange({ sendAmount: '9.99' });
  it('a swap with Soroswap’s own fee beside it is made: the two together are the sum that was shown', async () => {
    builds(classic(most, fee()));
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'sent' });
    expect(posted[0].operations.map(({ type }) => type)).toEqual(['pathPaymentStrictSend', 'payment']);
  });
  it('one last digit more than the fee that was shown is a rounding', async () => {
    builds(classic(exchange({ sendAmount: '9.9899999' }), fee({ amount: '0.0100001' })));
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'sent' });
  });
  it.each([
    ['the fee comes on top of the sum', [exchange(), fee()]],
    ['two last digits more than the fee that was shown', [exchange({ sendAmount: '9.9899998' }), fee({ amount: '0.0100002' })]],
    ['half a percent beside a swap that showed a tenth of one', [exchange({ sendAmount: '9.95' }), fee({ amount: '0.05' })]],
    ['a fee in another coin', [most, fee({ asset: real })]],
    ['two fees', [exchange({ sendAmount: '9.98' }), fee(), fee()]],
    ['a fee from another account', [most, fee({ source: other })]],
    ['the fee before the swap', [fee(), most]],
    ['something else beside it', [most, Operation.setOptions({ signer: { ed25519PublicKey: other, weight: 1 } })]],
    ['less may come back', [exchange({ sendAmount: '9.99', destMin: '1.98' }), fee()]],
    ['a part of the sum that goes nowhere', [exchange({ sendAmount: '9' })]],
  ])('%s: it is not signed', async (_, operations) => {
    builds(classic(...operations));
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'refused', message: expect.stringContaining('not the one shown') });
    expect(posted).toHaveLength(0);
  });

  // The shape of a swap on mainnet through the router.
  const ROUTER = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH';
  const [paid, got] = [Asset.native().contractId(Networks.PUBLIC), real.contractId(Networks.PUBLIC)];
  const address = (text: string) => new Address(text).toScVal();
  const units = (value: bigint) => nativeToScVal(value, { type: 'i128' });
  const invocation = (contract: string, name: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) =>
    new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: name, args })),
      subInvocations: subs,
    });
  const transfer = (amount: bigint, { asset = paid, name = 'transfer', from = me.publicKey() } = {}, below: xdr.SorobanAuthorizedInvocation[] = []) =>
    invocation(asset, name, [address(from), address(ROUTER), units(amount)], below);
  const UNKNOWN = StrKey.encodeContract(Buffer.alloc(32, 7));
  /** What an account may allow below a swap, and does not: every one but the move of exactly what is paid. */
  const notBelow: xdr.SorobanAuthorizedInvocation[][] = [
    [],
    [transfer(pays + 1n)],
    [transfer(pays - 1n)],
    [transfer(pays, { asset: got })],
    [transfer(pays, { name: 'approve' })],
    [transfer(pays, { from: other })],
    [transfer(60_000_000n), transfer(40_000_000n)],
    [transfer(pays), invocation(UNKNOWN, 'swap_all_my_collateral', [address(me.publicKey())])],
    [transfer(pays, {}, [invocation(UNKNOWN, 'swap_all_my_collateral', [])])],
    [invocation(ROUTER, 'swap_exact_tokens_for_tokens', [], [transfer(pays)])],
  ];
  const routed = ({ contract = ROUTER, to = me.publicKey(), least = LEAST, path = [paid, got], below = [transfer(pays)], fee = '40000' } = {}) => {
    const args = [units(pays), units(least), nativeToScVal(path.map((one) => new Address(one))), address(to), nativeToScVal(1_800_000_000n, { type: 'u64' })];
    const auth = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: invocation(contract, 'swap_exact_tokens_for_tokens', args, below),
    });
    return new TransactionBuilder(new Account(me.publicKey(), '1'), { fee, networkPassphrase: Networks.PUBLIC })
      .addOperation(Operation.invokeContractFunction({ contract, function: 'swap_exact_tokens_for_tokens', args, auth: [auth] }))
      .setTimeout(60)
      .build();
  };
  const expected = { account: me.publicKey(), paid: Asset.native(), pays, kept: 0n, got: real, least: LEAST, networkPassphrase: Networks.PUBLIC };

  it('through the router: the call that was shown, and none other', () => {
    expect(() => checkSwap(routed(), expected)).not.toThrow();
    for (const wrong of [{ to: other }, { least: LEAST - 2n }, { path: [paid, paid] }, { path: [got, paid] }, ...notBelow.map((below) => ({ below }))]) {
      expect(() => checkSwap(routed(wrong), expected)).toThrow('not the one shown');
    }
    expect(() => checkSwap(routed({ fee: '10000001' }), expected)).toThrow('network fee');
  });

  it('through several exchanges at once: swaps of mainnet’s shape, and none with anything else in it', () => {
    // Three, with an account, sums and times of our own: one exchange, another, and a split over four.
    const { account, swaps } = JSON.parse(gunzipSync(readFileSync(join(__dirname, 'recorded', 'swaps-split.json.gz'))).toString()) as { account: string; swaps: string[] };
    expect(swaps).toHaveLength(3);
    for (const swapped of swaps) {
      const tx = TransactionBuilder.fromXDR(swapped, Networks.PUBLIC) as Transaction;
      const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract();
      const [user, tokenIn, amount, , least] = call.args().map((arg): any => scValToNative(arg));
      const [from, into] = tokenIn === paid ? [Asset.native(), real] : [real, Asset.native()];
      const shown = { account, paid: from, pays: amount as bigint, kept: 0n, got: into, least: least as bigint, networkPassphrase: Networks.PUBLIC };
      expect(user).toBe(account);
      expect(() => checkSwap(tx, shown)).not.toThrow();
      for (const wrong of [{ pays: shown.pays - 1n }, { pays: shown.pays + 1n }, { paid: into }, { got: from }, { got: new Asset('USDC', other) }, { least: shown.least + 2n }, { account: other }]) {
        expect(() => checkSwap(tx, { ...shown, ...wrong })).toThrow('not the one shown');
      }
    }
  });

  it('through several exchanges at once: for this account alone, by the contract in use, and with nothing allowed but the move of what is paid', () => {
    const SPLITS = 'CARVQXFP4JF5ELLXUMQ6DALR346YVGBMQOHB4ENA7SSVXAYABXLBDDC4';
    const split = ({ user = me.publicKey(), contract = SPLITS, name = 'swap_exact_in', below = [transfer(pays)] } = {}) => {
      const args = [address(user), address(paid), units(pays), address(got), units(LEAST), xdr.ScVal.scvVec([]), xdr.ScVal.scvVoid()];
      const auth = new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: invocation(contract, name, args, below),
      });
      return new TransactionBuilder(new Account(me.publicKey(), '1'), { fee: '40000', networkPassphrase: Networks.PUBLIC }).addOperation(Operation.invokeContractFunction({ contract, function: name, args, auth: [auth] })).setTimeout(60).build();
    };
    expect(() => checkSwap(split(), expected)).not.toThrow();
    for (const wrong of [{ user: other }, { contract: ROUTER }, { name: 'swap_exact_out' }, { contract: UNKNOWN, name: 'transfer' }, ...notBelow.map((below) => ({ below }))]) {
      expect(() => checkSwap(split(wrong), expected)).toThrow('not the one shown');
    }
    // Soroswap moves to a new contract now and then. Then it takes a newer Veil, and trying again does not help.
    for (const swapped of [split({ contract: UNKNOWN }), split({ contract: UNKNOWN, name: 'swap' }), routed({ contract: UNKNOWN })]) {
      expect(() => checkSwap(swapped, expected)).toThrow(/^Veil needs an update to swap this way, so nothing was sent\. /);
    }
    // A call of something else altogether.
    const plain = new TransactionBuilder(new Account(me.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.PUBLIC }).addOperation(new Contract(paid).call('transfer', address(me.publicKey()), address(other), units(pays))).setTimeout(60).build();
    expect(() => checkSwap(plain, expected)).toThrow('not the one shown');
  });
});

it('a price that was looked at for long is asked for again, and never with less than was shown', async () => {
  // A little better than it was: half a percent below that would be less than what was shown.
  mockQuote.mockImplementation(async ({ slippageBps, assetIn, assetOut }: { slippageBps: number; assetIn: string; assetOut: string }) => ({ ...quoteOf(19_950_000n, slippageBps), assetIn, assetOut }));
  mockBuild.mockImplementation(async ({ quote }: { quote: { otherAmountThreshold: bigint } }) => ({ xdr: classic(exchange({ destMin: (Number(quote.otherAmountThreshold) / 1e7).toFixed(7) })).toXDR() }));
  expect(await swapping.swap(price(Date.now() - 1), nothing)).toMatchObject({ is: 'sent' });
  const [least] = posted[0].operations.map((one) => BigInt(Math.round(Number((one as Operation.PathPaymentStrictSend).destMin) * 1e7)));
  expect(least).toBeGreaterThanOrEqual(LEAST);
});

it('what Soroswap keeps is said with the price: the sum when its quote shows it, and never nothing', async () => {
  const asked = (rawTrade?: object) => {
    mockQuote.mockImplementation(async ({ assetIn, assetOut }: { assetIn: string; assetOut: string }) => ({ ...quoteOf(GETS), assetIn, assetOut, rawTrade }));
    return swapping.readPrice({ account: me.publicKey(), from: xlm, to: usdc, pays });
  };
  // In whole coins, or in the smallest unit: Soroswap's pages have the one and the other.
  for (const swapped of ['9.9900000', '99900000']) expect(await asked({ source_amount: swapped })).toMatchObject({ gets: GETS, exchangeFee: '0.01 XLM, in the price', kept: 100_000n });
  for (const other of [undefined, {}, { source_amount: '10.0000000' }, { source_amount: '100000000' }, { source_amount: 'x' }]) expect(await asked(other)).toMatchObject({ exchangeFee: 'In the price', kept: 0n });
});

describe('one whose answer got lost', () => {
  it.each([504, 500, 502, null])('(%s) has its hash, and no second one is made before it is known', async (says) => {
    answer = says;
    builds(classic(exchange()));
    const lost = await swapping.swap(price(), nothing);
    expect(lost).toMatchObject({ is: 'unknown', hash: posted[0].hash().toString('hex'), until: expect.any(Number) });
    answer = 200;
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'refused', message: expect.stringContaining('not confirmed yet') });
    expect(posted).toHaveLength(1);

    node = 'NOT_FOUND';
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'sent' });
  });

  it('and went through after all: that is said, before the same is made again', async () => {
    answer = 504;
    builds(classic(exchange()));
    await swapping.swap(price(), nothing);
    [answer, node] = [200, 'SUCCESS'];
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'refused', message: expect.stringContaining('went through') });
    expect(posted).toHaveLength(1);
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'sent' });
  });

  it('a no of the exchange is a no', async () => {
    answer = 400;
    builds(classic(exchange()));
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'refused' });
    answer = 200;
    expect(await swapping.swap(price(), nothing)).toMatchObject({ is: 'sent' });
  });
});
