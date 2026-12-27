/**
 * Money that leaves the wallet: moved to the spending account, paid for an order, and sent.
 * It is the app's own code from the button down to the ledger. Put in are a ledger that keeps
 * XLM as Stellar does, the wallet's own call, which the passkey signs, and the SDK's making of
 * a wallet. The accounts are made for the test.
 *
 * What each step takes was simulated on Stellar's mainnet on 26 December 2026, with keys
 * made for that: making a wallet 0.0847674 XLM, a transfer out of it to an account
 * 0.0118624, and to a contract that never held the coin 0.0549652. An account has to have
 * 0.01 XLM more free for each, which is what Veil offers for a place in a ledger; the
 * ledger took 0.00002 of that.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Account, Asset, Keypair, Networks, Operation, StrKey, Transaction, TransactionBuilder, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { computeWalletAddress, type TransactionSigner } from '@veil/sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
const mockPrompt = jest.fn(async () => {});
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPrompt() }));
const mockInvoke = jest.fn();
jest.mock('../../lib/contractInvoke', () => ({ invokeAsWallet: (...args: unknown[]) => mockInvoke(...args) }));
/** What Veil takes for a payment: its server says so. */
let mockVeilFee: PlatformFee | null = null;
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => mockVeilFee }));
jest.mock('../home', () => ({ readPrices: async () => ({}) }));

import { enableUsdc } from '../../lib/enableUsdc';
import { clearFederationCache } from '../../lib/federation';
import { NETWORKS, clearNetworkOverride, hydrateNetwork, setNetwork } from '../../lib/network';
import type { PlatformFee } from '../../lib/platformFee';
import { FIRST_SPEND_LIMITATION_MESSAGE as LINKS } from '../../lib/platformLimitation';
import { previewSpendFee, spendAsset } from '../../lib/spendAsset';
import { setPasskeyPublicKey, setSignerSecret, setWalletAddress } from '../../lib/walletStore';
import { rememberPaid, settlePaid } from '../../shared/lib/depositsPaid';
import { deviceStore } from '../../shared/lib/deviceStore';
import { getUsdcIssuer } from '../../shared/lib/network';
import { formatUnits, parseUnits } from '../../shared/lib/yield/units';
import type { Doing } from '../act';
import { turnUsdcOn } from '../crossChain';
import { moveFromWallet, readMoney, type Coin } from '../money';
import { quoteSend, readSend, readTo, send, toMove, type Memo, type SendQuote, type To } from '../send';
import { catchAll, type Asked } from '../testing/http';

const OFFER = 100_000n;
const TAKEN = 200n;
const CLASSIC_TAKEN = 100n;
const KEPT_EACH = 5_000_000n;

const XLM = Asset.native().contractId(Networks.PUBLIC);

const me = Keypair.random();
const shop = Keypair.random().publicKey();
const veil = Keypair.random().publicKey();
const contract = StrKey.encodeContract(Buffer.alloc(32, 5));
/** A point that a passkey could have made: only its address matters here. */
const passkey = new Uint8Array(65).fill(9);
passkey[0] = 4;

let issuer: string;
let wallet: string;
let release = () => {};

/** The ledger: the spending account, and what is in the wallet's contract. `forOthers` of its entries it keeps for others. */
let now: { xlm: bigint; entries: number; forOthers: number; usdc: bigint | null; made: boolean; number: bigint; wallet: Record<Coin, bigint> };
/** What Horizon has seen of it: it can be behind. */
let seen: typeof now;
let behind: number;
let asks: { making: bigint; moving: bigint; toContract: bigint };
/** Whether the RPC says if the wallet is made, and whether Horizon answers at all. */
let answers: { made: boolean; horizon: boolean };
/** Counts the looks at the network down to one that gets no answer. */
let silentIn: number;
/** Whether the spending account is on the ledger. */
let open: boolean;
let steps: string[];
/** What was offered, in units, for each transaction that came to Horizon, and the memo it had. */
let offered: string[];
let memos: string[];
/** What the name server of bank.example says of any name. */
let named: object;
/** What Horizon says of the shop that is paid, and the RPC of the contract that is. */
let shopIs: 'there' | 'not there' | 'silent' | 'in need of a memo';
let contractIs: 'there' | 'not there' | 'silent';

const units = (text: string) => parseUnits(text)!;
const free = (of = now) => of.xlm - BigInt(2 + of.entries) * KEPT_EACH;

/** One transaction of the spending account: its fee has to be free with all of the offer, and the ledger takes less. */
function pays(resources: bigint, taken: bigint): void {
  if (free() < resources + OFFER) {
    const no = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('0'), result: xdr.TransactionResultResult.txInsufficientBalance(), ext: new xdr.TransactionResultExt(0) });
    throw new Error(`Transaction rejected: ${no.toXDR('base64')} (txInsufficientBalance)`);
  }
  now = { ...now, xlm: now.xlm - resources - taken, number: now.number + 1n };
}
/** Horizon notes a transaction that came by the RPC a moment later: after so many looks. The first `lost` of them get no answer. */
let lag: number;
let lost: number;
let unheard: number;
const later = () => {
  behind = lag;
  unheard = lost;
};
/** The app looks every 1.5 seconds. This test does not wait for that, nor at its end for a time limit that is left. */
const wait = global.setTimeout as unknown as (run: () => void, ms?: number, ...rest: unknown[]) => { unref(): unknown };
const soon = ((run: () => void, ms?: number, ...rest: unknown[]) => wait(run, ms === 1_500 ? 0 : ms, ...rest).unref()) as unknown as typeof setTimeout;

/** The SDK's making of a wallet, as far as it matters here: it has the key sign what the network asks for it. */
const deploy = jest.fn(async (signer: TransactionSigner) => {
  if (now.made) return { alreadyDeployed: true };
  const networkPassphrase = NETWORKS.mainnet.networkPassphrase;
  const fee = String(asks.making + OFFER);
  const tx = new TransactionBuilder(new Account(me.publicKey(), String(now.number)), { fee, networkPassphrase }).addOperation(Operation.bumpSequence({ bumpTo: '0' })).setTimeout(30).build();
  await signer.signTransaction(tx.toXDR(), { networkPassphrase });
  pays(asks.making, TAKEN);
  now = { ...now, made: true };
  later();
  steps.push('wallet made');
  return { alreadyDeployed: false };
});

function answer({ method, url, body }: Asked) {
  const json = (value: unknown, status = 200) => ({ status, body: JSON.stringify(value) });
  const toRpc = url.startsWith(NETWORKS.mainnet.rpcUrl);
  if ((toRpc || method === 'GET') && --silentIn === 0) return { status: 503, body: '' };
  if (toRpc) {
    const { method: asked, params } = JSON.parse(body!) as { method: string; params: { keys: string[] } };
    if (asked !== 'getLedgerEntries') throw new Error(`Not a question of this test: ${asked}`);
    const [key] = params.keys.map((one) => xdr.LedgerKey.fromXDR(one, 'base64').contractData());
    // The wallet itself, or what a coin's contract has noted for it.
    const instance = key.key().switch().name === 'scvLedgerKeyContractInstance';
    const of = scValToNative(xdr.ScVal.scvAddress(key.contract()));
    if (instance && (of === contract ? contractIs === 'silent' : !answers.made)) return json({}, 503);
    const coin = of === XLM ? 'XLM' : 'USDC';
    const val = instance ? xdr.ScVal.scvVoid() : nativeToScVal({ amount: now.wallet[coin], authorized: true, clawback: false }, { type: { amount: ['symbol', 'i128'], authorized: ['symbol', null], clawback: ['symbol', null] } });
    const entry = xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({ ext: new xdr.ExtensionPoint(0), contract: key.contract(), key: key.key(), durability: key.durability(), val }));
    const there = !instance || (of === contract ? contractIs === 'there' : now.made) ? [{ key: params.keys[0], xdr: entry.toXDR('base64'), lastModifiedLedgerSeq: 1, liveUntilLedgerSeq: 100 }] : [];
    return json({ jsonrpc: '2.0', id: 1, result: { entries: there, latestLedger: 2 } });
  }
  if (url === 'https://bank.example/.well-known/stellar.toml') return { status: 200, body: 'FEDERATION_SERVER="https://bank.example/names"' };
  if (url.startsWith('https://bank.example/names?')) return json(named);
  if (!answers.horizon || unheard-- > 0) return json({ title: 'Service Unavailable', status: 503 }, 503);
  if (method === 'POST') {
    const tx = new Transaction(new URLSearchParams(body!).get('tx')!, Networks.PUBLIC);
    const no = (transaction: string, operations?: string[]) => json({ title: 'Transaction Failed', status: 400, extras: { result_codes: { transaction, operations } } }, 400);
    offered.push(tx.fee);
    memos.push(`${tx.memo.type} ${tx.memo.value}`);
    if (BigInt(tx.sequence) !== now.number + 1n) return no('tx_bad_seq');
    if (free() < BigInt(tx.fee)) return no('tx_insufficient_balance');
    let next = { ...now, xlm: now.xlm - CLASSIC_TAKEN * BigInt(tx.operations.length), number: now.number + 1n };
    const did: string[] = [];
    for (const op of tx.operations) {
      if (op.type === 'changeTrust') {
        if (free(next) < KEPT_EACH) return no('tx_failed', ['op_low_reserve']);
        next = { ...next, entries: next.entries + 1, usdc: 0n };
        did.push('USDC turned on');
      } else if (op.type === 'payment') {
        const amount = units(op.amount);
        if (amount > (op.asset.isNative() ? free(next) : (next.usdc ?? 0n))) return no('tx_failed', ['op_underfunded']);
        next = op.asset.isNative() ? { ...next, xlm: next.xlm - amount } : { ...next, usdc: next.usdc! - amount };
        did.push(`${formatUnits(amount)} ${op.asset.getCode()} ${op.destination === veil ? 'to Veil' : 'paid'}`);
      }
    }
    now = next;
    behind = 0;
    steps.push(...did);
    return json({ hash: tx.hash().toString('hex'), successful: true });
  }
  if (url.includes('/accounts/')) {
    const toShop = url.includes(shop);
    if (toShop && shopIs === 'silent') return json({}, 503);
    if (toShop ? shopIs === 'not there' : !open && url.includes(me.publicKey())) return json({ title: 'Resource Missing', status: 404 }, 404);
    if (behind > 0) behind -= 1;
    else seen = now;
    const { xlm, entries, forOthers, usdc, number } = url.includes(me.publicKey()) ? seen : { ...seen, xlm: units('9'), entries: 1, forOthers: 0, usdc: 0n };
    const id = url.split('/accounts/')[1];
    return json({
      id,
      account_id: id,
      sequence: String(number),
      subentry_count: entries - forOthers,
      num_sponsoring: forOthers,
      num_sponsored: 0,
      data_attr: toShop && shopIs === 'in need of a memo' ? { 'config.memo_required': 'MQ==' } : {},
      balances: [
        ...(usdc === null ? [] : [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: formatUnits(usdc), limit: '922337203685.4775807', selling_liabilities: '0.0000000' }]),
        { asset_type: 'native', balance: formatUnits(xlm), selling_liabilities: '0.0000000' },
      ],
      _links: {},
    });
  }
  return json({ _embedded: { records: [{ closed_at: new Date().toISOString(), sequence: 9 }] } });
}

/** The payments that this phone knows of are kept beside AsyncStorage. */
const forget = () => deviceStore.keys().forEach((key) => deviceStore.remove(key));

beforeEach(async () => {
  mockSecure.clear();
  await AsyncStorage.clear();
  forget();
  await hydrateNetwork();
  await setNetwork('mainnet');
  clearFederationCache();
  issuer = getUsdcIssuer();
  wallet = computeWalletAddress(NETWORKS.mainnet.factoryContractId, passkey, NETWORKS.mainnet.networkPassphrase);
  await setSignerSecret(me.secret());
  await setWalletAddress(wallet);
  await setPasskeyPublicKey(Buffer.from(passkey).toString('hex'));
  asks = { making: 847_674n, moving: 118_624n, toContract: 549_652n };
  answers = { made: true, horizon: true };
  shopIs = 'there';
  contractIs = 'there';
  silentIn = 0;
  open = true;
  behind = 0;
  lag = 2;
  lost = 0;
  unheard = 0;
  steps = [];
  offered = [];
  memos = [];
  mockVeilFee = null;
  jest.spyOn(global, 'setTimeout').mockImplementation(soon);
  mockPrompt.mockClear();
  deploy.mockClear();
  mockInvoke.mockReset().mockImplementation(async (contract: string, method: string, args: xdr.ScVal[]) => {
    const [from, to, amount] = args.map((one) => scValToNative(one));
    const coin = contract === XLM ? 'XLM' : 'USDC';
    expect([method, from]).toEqual(['transfer', wallet]);
    const mine = to === me.publicKey();
    if (!now.made) throw new Error('there is no wallet yet');
    if (amount > now.wallet[coin]) throw new Error('HostError: Error(Contract, #10) balance is not sufficient to spend');
    if (mine && coin === 'USDC' && now.usdc === null) throw new Error('HostError: Error(Contract, #13) trustline entry is missing for account');
    pays(to.startsWith('C') ? asks.toContract : asks.moving, TAKEN);
    now = { ...now, wallet: { ...now.wallet, [coin]: now.wallet[coin] - amount } };
    if (mine) now = { ...now, ...(coin === 'XLM' ? { xlm: now.xlm + amount } : { usdc: now.usdc! + amount }) };
    later();
    steps.push(`${formatUnits(amount)} ${coin} ${mine ? 'moved' : 'paid'}`);
    return 'cd'.repeat(32);
  });
  release = catchAll(async (question) => answer(question));
});
afterEach(async () => {
  release();
  jest.restoreAllMocks();
  await clearNetworkOverride();
});

/** `xlm` free in an account with two entries of its own. */
function holds(xlm: string, { usdc = null, made = true, forOthers = 0 }: { usdc?: bigint | null; made?: boolean; forOthers?: number } = {}) {
  const entries = (usdc === null ? 2 : 3) + forOthers;
  now = { xlm: units(xlm) + BigInt(2 + entries) * KEPT_EACH, entries, forOthers, usdc, made, number: 41n, wallet: { XLM: 0n, USDC: 0n } };
  seen = now;
}

/** Moves `amount`, of a wallet that holds `more` besides. */
async function move(coin: Coin, amount: string, more = 0n) {
  const told: Doing['is'][] = [];
  now.wallet[coin] = units(amount) + more;
  const ended = await moveFromWallet({ network: 'mainnet', account: me.publicKey() }, { coin, amount: units(amount), deploy }, (doing) => void told.push(doing.is));
  return { ended, told };
}
const why = (ended: { is: string; message?: string }) => (ended.is === 'refused' ? ended.message : ended.is);

describe('the amount that was shown is the amount that moves', () => {
  it.each([
    ['0.6', '5', 0n],
    ['5', '20', 0n],
    ['0.1', '0.7', 0n],
    ['0.6', '4.9', 1_000_000n],
    ['0.6', '1.2345678', 37_654_322n],
  ])('%s XLM free, and %s XLM to move', async (xlm, amount, more) => {
    holds(xlm);
    const { ended } = await move('XLM', amount, more);
    expect(why(ended)).toBe('sent');
    expect(steps).toEqual([`${amount} XLM moved`]);
    expect(ended).toMatchObject({ hash: 'cd'.repeat(32) });
    expect(now.wallet.XLM).toBe(more);
    // It is there when it is said to be there, though Horizon was behind.
    expect(seen).toEqual(now);
  });

  it('has moved also when Horizon does not show it', async () => {
    holds('0.6');
    lag = 99;
    expect(why((await move('XLM', '5')).ended)).toBe('sent');
    expect(steps).toEqual(['5 XLM moved']);
  });

  it('USDC too, to the last unit', async () => {
    holds('1', { usdc: 3n });
    expect(why((await move('USDC', '123456789.1234567')).ended)).toBe('sent');
    expect(steps).toEqual(['123456789.1234567 USDC moved']);
  });
});

describe('the first use of a wallet', () => {
  const FIRST_USDC = { usdc: null, made: false };

  it('needs 0.66 XLM for USDC that is not turned on yet: with 0.6 nothing is sent, opened or asked for', async () => {
    holds('0.6', FIRST_USDC);
    const { ended, told } = await move('USDC', '1');
    expect(steps).toEqual([]);
    expect(why(ended)).toBe(`Your spending account needs 0.66 XLM to spare for this, and it has 0.6. Nothing was sent. Send at least 0.06 XLM to ${me.publicKey()} first.`);
    expect(told).toEqual(['checking', 'refused']);
    expect(mockPrompt).not.toHaveBeenCalled();
    expect(free()).toBe(units('0.6'));
  });

  it.each(['0.66', '0.68', '0.75', '1.2'])('goes through with %s XLM free', async (xlm) => {
    holds(xlm, FIRST_USDC);
    expect(why((await move('USDC', '1')).ended)).toBe('sent');
    // What keeps XLM aside comes after what can still be refused.
    expect(steps).toEqual(['wallet made', 'USDC turned on', '1 USDC moved']);
  });

  it('goes through with as much as it asks for, and with less nothing is sent, whatever is still to be made', async () => {
    const cases: [Coin, Parameters<typeof holds>[1], string, number][] = [
      ['XLM', { made: true }, '0.03', 1],
      ['XLM', { made: false }, '0.15', 2],
      ['USDC', { made: true, usdc: 0n }, '0.03', 1],
      ['USDC', { made: false, usdc: 0n }, '0.15', 2],
      ['USDC', { made: true }, '0.54', 2],
      ['USDC', { made: false }, '0.66', 3],
    ];
    for (const [coin, there, needs, many] of cases) {
      steps = [];
      holds(needs, there);
      expect(why((await move(coin, '1')).ended)).toBe('sent');
      expect(steps).toHaveLength(many);
      steps = [];
      holds(formatUnits(units(needs) - 1n), there);
      expect(why((await move(coin, '1')).ended)).toContain(`needs ${needs} XLM to spare for this, and it has ${formatUnits(units(needs) - 1n)}.`);
      expect(steps).toEqual([]);
    }
  });

  it('turns nothing on when the network asks far more than usual for the wallet', async () => {
    holds('3', FIRST_USDC);
    asks.making = units('0.6');
    expect(why((await move('USDC', '1')).ended)).toBe('The network asks 0.61 XLM for this just now, far more than usual. Nothing was sent. Try again later.');
    expect(steps).toEqual([]);
  });

  it('goes on when the network did not say whether the wallet is made, and it is, also with too little XLM to make one', async () => {
    holds('0.05', { usdc: 0n });
    answers.made = false;
    expect(why((await move('USDC', '1')).ended)).toBe('sent');
    expect(steps).toEqual(['1 USDC moved']);
    expect(deploy).toHaveBeenCalledTimes(1);
  });

  it('needs as much when the network did not say whether the wallet is made, and it is not: with less nothing is sent', async () => {
    answers.made = false;
    for (const xlm of ['0.55', '0.6', '0.6599999']) {
      holds(xlm, FIRST_USDC);
      expect(why((await move('USDC', '1')).ended)).toContain(`needs 0.66 XLM to spare for this, and it has ${xlm}. Nothing was sent.`);
      expect(steps).toEqual([]);
    }
    holds('0.66', FIRST_USDC);
    expect(why((await move('USDC', '1')).ended)).toBe('sent');
    expect(steps).toEqual(['wallet made', 'USDC turned on', '1 USDC moved']);
  });

  it('sends nothing when it cannot be seen what the account has', async () => {
    holds('3', FIRST_USDC);
    answers.horizon = false;
    expect(why((await move('USDC', '1')).ended)).toBe('Stellar did not answer just now. Check your connection, then try again in a moment.');
    expect(steps).toEqual([]);
  });
});

describe('a first use, when one look at the network gets no answer, whichever it is', () => {
  /** What takes 1 USDC out of the wallet, the XLM that has to be free for all of it, and less, which is enough to make the wallet. */
  const presses: [string, string, string, () => Promise<unknown>][] = [
    ['a move', '0.66', '0.55', () => moveFromWallet({ network: 'mainnet', account: me.publicKey() }, { coin: 'USDC', amount: units('1'), deploy }, () => {})],
    ['an order', '0.15', '0.1', () => spendAsset({ to: shop, amount: '1', asset: { code: 'USDC', issuer }, deploy, veilFee: null })],
    [
      'a payment',
      '0.15',
      '0.1',
      async () => {
        const there = (await readSend())!;
        const quoted = await quoteSend({ now: there, coin: there.coins.find(({ code }) => code === 'USDC')!, typed: '1', to: { address: shop, kind: 'account', name: null, request: null, behind: null }, memo: null });
        if (quoted.ok) await send(quoted.quote, deploy, () => {});
      },
    ],
  ];
  const begin = async (xlm: string, look: number) => {
    await AsyncStorage.clear();
    holds(xlm, { made: false });
    now.wallet.USDC = units('1');
    steps = [];
    silentIn = look;
  };

  it.each(presses)('%s sends nothing with less than %s XLM', async (_what, _needs, less, press) => {
    let look = 0;
    do {
      await begin(less, (look += 1));
      await press().catch(() => undefined);
      expect([look, steps]).toEqual([look, []]);
    } while (silentIn <= 0);
  });

  it.each(presses)('%s is done once with %s XLM, at the second press at the latest', async (_what, needs, _less, press) => {
    let look = 0;
    do {
      await begin(needs, (look += 1));
      await press().catch(() => undefined);
      if (now.wallet.USDC > 0n) await press();
      expect([look, now.wallet.USDC, steps.filter((step) => /moved|paid/.test(step)).length]).toEqual([look, 0n, 1]);
    } while (silentIn <= 0);
    expect(look).toBeGreaterThan(3);
  });
});

describe('turning USDC on by itself', () => {
  const NEEDS = 'Your spending account needs 0.51 XLM to spare for this, and it has 0.5099999. Nothing was sent.';

  it('looks at what is free of the XLM, before the passkey, and with too little sends nothing', async () => {
    // The account has 2.5099999 XLM, of which Stellar keeps 2 aside already.
    holds('0.5099999');
    expect(await enableUsdc().catch((error: Error) => error.message)).toContain(NEEDS);
    expect(why(await turnUsdcOn(() => {}))).toContain(NEEDS);
    expect(offered).toEqual([]);
    expect(mockPrompt).not.toHaveBeenCalled();
  });

  it('goes through with exactly that much, and offers 0.01 XLM like everything else', async () => {
    for (const turnOn of [enableUsdc, () => turnUsdcOn(() => {})]) {
      holds('0.51');
      await turnOn();
    }
    expect(steps).toEqual(['USDC turned on', 'USDC turned on']);
    expect(offered).toEqual(['100000', '100000']);
    expect(mockPrompt).toHaveBeenCalledTimes(1);
  });

  it('is done when it is on already, also with next to nothing free', async () => {
    holds('0.0000001', { usdc: 0n });
    expect(await enableUsdc()).toBeNull();
    expect(offered).toEqual([]);
  });

  it('says how much opens a spending account that is not there yet', async () => {
    holds('0.0000001');
    open = false;
    expect(await enableUsdc().catch((error: Error) => error.message)).toBe(`Your spending account is not open yet. Nothing was sent. Send at least 1.51 XLM to ${me.publicKey()} first.`);
    expect(why((await move('USDC', '1')).ended)).toContain('Send at least 1.54 XLM');
    expect(steps).toEqual([]);
  });
});

describe('an order that is paid', () => {
  /** Pays `amount` with `more` of it in the wallet. Gives what was refused, in words, or what it did. */
  async function pay(coin: Coin, amount: string, more: string) {
    now.wallet[coin] = more ? units(more) : 0n;
    steps = [];
    const asset = coin === 'USDC' ? { code: 'USDC', issuer } : undefined;
    const veilFee = await previewSpendFee({ amount, asset });
    return spendAsset({ to: shop, amount, asset, deploy, veilFee }).then(
      () => steps,
      (error: Error) => {
        expect(steps).toEqual([]);
        return error.message;
      },
    );
  }

  it('with XLM that lies partly in a wallet never used moves what is missing once, with what that costs', async () => {
    holds('3', { made: false });
    expect(await pay('XLM', '8', '6')).toEqual(['wallet made', '5.17 XLM moved', '8 XLM paid']);
    expect(mockPrompt).not.toHaveBeenCalled();
    holds('3');
    expect(await pay('XLM', '8', '6')).toEqual(['5.05 XLM moved', '8 XLM paid']);
  });

  it('can take all that both have, and one unit more is refused before anything is sent', async () => {
    for (const [made, all] of [[true, '8.95'], [false, '8.83']] as const) {
      holds('3', { made });
      expect(await pay('XLM', all, '6')).toEqual([...(made ? [] : ['wallet made']), '6 XLM moved', `${all} XLM paid`]);
      holds('3', { made });
      expect(await pay('XLM', `${all}00001`, '6')).toBe(`Your wallet holds ${all} XLM, less than ${all}00001.`);
    }
    holds('3');
    expect(await pay('XLM', '2.98', '')).toEqual(['2.98 XLM paid']);
    holds('3');
    expect(await pay('XLM', '2.9800001', '')).toBe('Your wallet holds 2.98 XLM, less than 2.9800001.');
  });

  it('goes on after the move when Horizon does not answer every look for it', async () => {
    lost = 3;
    holds('3', { made: false });
    expect(await pay('XLM', '8', '6')).toEqual(['wallet made', '5.17 XLM moved', '8 XLM paid']);
    holds('0.05', { usdc: units('1') });
    expect(await pay('USDC', '2.5', '2')).toEqual(['1.5 USDC moved', '2.5 USDC paid']);
  });

  it('says that it waits when the money moved and Horizon does not show it', async () => {
    holds('3');
    lag = 99;
    now.wallet.XLM = units('6');
    await expect(spendAsset({ to: shop, amount: '8', deploy, veilFee: null })).rejects.toThrow(/^The XLM moved into your spending account but has not shown up yet[.] Wait a moment, then pay again[.]$/);
    expect(steps).toEqual(['5.05 XLM moved']);
  });

  it('with USDC in two places needs XLM for all of its steps, or nothing is sent', async () => {
    holds('0.17', { usdc: units('1'), made: false });
    expect(await pay('USDC', '2.5', '2')).toEqual(['wallet made', '1.5 USDC moved', '2.5 USDC paid']);
    holds('0.1699999', { usdc: units('1'), made: false });
    expect(await pay('USDC', '2.5', '2')).toContain('needs 0.17 XLM to spare for this, and it has 0.1699999.');
    holds('0.05', { usdc: units('1') });
    expect(await pay('USDC', '2.5', '2')).toEqual(['1.5 USDC moved', '2.5 USDC paid']);
  });

  it('out of the wallet alone has its XLM looked for too', async () => {
    holds('0.15', { made: false });
    expect(await pay('USDC', '2', '2')).toEqual(['wallet made', '2 USDC paid']);
    holds('0.1499999', { made: false });
    expect(await pay('USDC', '2', '2')).toContain('needs 0.15 XLM to spare for this, and it has 0.1499999.');
  });

  it('never counts XLM that the account keeps aside for others', async () => {
    holds('1.5', { forOthers: 3 });
    expect(await pay('XLM', '2', '')).toBe('Your wallet holds 1.48 XLM, less than 2.');
  });

  it('takes the Veil fee that is shown, and shows none that it would not take', async () => {
    mockVeilFee = { amount: '0.05', assetCode: 'XLM', assetIssuer: null, destination: veil };
    holds('3');
    expect(await pay('XLM', '2.93', '')).toEqual(['2.93 XLM paid', '0.05 XLM to Veil']);
    holds('3');
    expect(await pay('XLM', '2.9300001', '')).toEqual(['2.9300001 XLM paid']);
  });
});

describe('Send', () => {
  const to = (address: string) => ({ address, kind: address.startsWith('C') ? ('contract' as const) : ('account' as const), name: null, request: null, behind: null });
  /** Looks at what there is and checks the payment, as the page does. */
  async function check(coin: Coin, typed: string, address = shop, memo: Memo | null = null) {
    const there = (await readSend())!;
    return { there, quoted: await quoteSend({ now: there, coin: there.coins.find(({ code }) => code === coin)!, typed, to: to(address), memo }) };
  }
  /** Checks it and pays it. Gives why the check says no, or what was done and the fee that was named for it. */
  async function pay(coin: Coin, typed: string, address = shop) {
    steps = [];
    const { quoted } = await check(coin, typed, address);
    if (!quoted.ok) {
      expect(steps).toEqual([]);
      return quoted.why;
    }
    expect(why(await send(quoted.quote, deploy, () => {}))).toBe('sent');
    return [quoted.quote.fee, ...steps];
  }

  it('to a name whose server says which memo to use, the check has that memo and the spending account signs it', async () => {
    holds('20');
    now.wallet.XLM = units('40');
    named = { stellar_address: 'ada*bank.example', account_id: shop, memo_type: 'id', memo: '123456' };
    const read = (await readTo('ada*bank.example')) as Extract<To, { is: 'ready' }>;
    const there = (await readSend())!;
    const quoted = (await quoteSend({ now: there, coin: there.coins[0], typed: '5', to: read.to, memo: read.asked.memo })) as { ok: true; quote: SendQuote };
    expect(quoted).toMatchObject({ ok: true, quote: { from: 'spending', memo: { text: '123456', type: 'id' } } });
    expect(why(await send(quoted.quote, deploy, () => {}))).toBe('sent');
    expect([steps, memos]).toEqual([['5 XLM paid'], ['id 123456']]);
  });

  it.each(['wallet', 'spending'] as const)('looks at the account that is paid before anything is signed (out of: %s)', async (from) => {
    holds('20');
    if (from === 'wallet') now.wallet.XLM = units('40');
    const said = async () => (await check('XLM', '5')).quoted;
    expect(await said()).toMatchObject({ ok: true, quote: { from, note: null } });
    shopIs = 'in need of a memo';
    expect(await said()).toEqual({ ok: false, memo: true, why: 'This address needs a memo. Whoever gave you the address has given you one too.' });
    shopIs = 'silent';
    expect(await said()).toEqual({ ok: false, why: 'Stellar did not answer when Veil checked the address, so nothing was sent. Try again in a moment.' });
    shopIs = 'not there';
    expect(await said()).toMatchObject({ ok: true, quote: { from: 'spending', opens: true, note: 'This account is not on Stellar yet. Your payment opens it.' } });
  });

  it('never pays the contract of a coin, whoever gives it', async () => {
    for (const [code, its] of [['XLM', XLM], ['USDC', new Asset('USDC', issuer).contractId(Networks.PUBLIC)]]) {
      expect(await readTo(its)).toEqual({ is: 'no', why: `This is the address of the coin ${code} itself, not of a wallet. What is sent there is lost.` });
    }
    named = { stellar_address: 'coin*bank.example', account_id: XLM };
    expect(await readTo('coin*bank.example')).toEqual({ is: 'no', why: 'coin*bank.example does not point to an address that can be paid.' });
    expect(await readTo(contract)).toMatchObject({ is: 'ready', to: { kind: 'contract' } });
  });

  it('says that nobody has set up a wallet at a contract’s address, beside all else there is to know, and only when the network says so', async () => {
    const nobody = 'Nobody has set up a wallet at this address on Stellar yet. If it was made for test money, what you send is lost. Ask whoever gave it to you first.';
    const links = 'This first payment links your wallet to this app for good. The website can then no longer move what is in the wallet.';
    const earlier = 'Your payment of 5 XLM to this address a moment ago went through. This is another one.';
    const cases = [
      ['not there', 0n, false, 'spending', nobody],
      ['not there', units('40'), true, 'wallet', nobody],
      ['not there', units('40'), false, 'wallet', `${nobody} ${links}`],
      ['not there', units('40'), false, 'wallet', `${earlier} ${nobody} ${links}`],
      ['silent', units('40'), false, 'wallet', links],
      ['silent', units('40'), true, 'wallet', null],
      ['there', units('40'), true, 'wallet', null],
    ] as const;
    for (const [is, inWallet, made, from, note] of cases) {
      await AsyncStorage.clear();
      forget();
      if (note?.includes(earlier)) {
        rememberPaid({ network: 'mainnet', address: contract, asset: 'XLM', amount: units('5'), hash: 'ab'.repeat(32), until: Math.floor(Date.now() / 1000) + 30 });
        settlePaid('ab'.repeat(32), 'landed');
      }
      holds('20', { made });
      now.wallet.XLM = inWallet;
      contractIs = is;
      expect((await check('XLM', '5', contract)).quoted).toMatchObject({ ok: true, quote: { from, note } });
    }
    // The same when a link brings the address and the sum.
    contractIs = 'not there';
    now.wallet.XLM = 0n;
    const read = (await readTo(`web+stellar:pay?destination=${contract}&amount=5`)) as Extract<To, { is: 'ready' }>;
    const there = (await readSend())!;
    expect(await quoteSend({ now: there, coin: there.coins[0], typed: read.asked.amount!, to: read.to, memo: read.asked.memo })).toMatchObject({ ok: true, quote: { amount: units('5'), note: nobody } });
  });

  it('to one’s own wallet the spending account pays, whatever is in the wallet, and all of it is kept', async () => {
    const note = 'This is your own wallet. The money moves there from your spending account, and only the network fee is spent.';
    for (const [inWallet, made] of [[units('10'), true], [units('10'), false], [units('1'), true], [0n, false]] as const) {
      holds('50', { usdc: units('8'), made });
      now.wallet = { XLM: inWallet, USDC: inWallet };
      expect((await check('XLM', '3', wallet)).quoted).toMatchObject({ ok: true, quote: { from: 'spending', keeps: now.xlm + inWallet, note } });
      expect((await check('USDC', '3', wallet)).quoted).toMatchObject({ ok: true, quote: { from: 'spending', keeps: units('8') + inWallet, note } });
    }
    named = { stellar_address: 'me*bank.example', account_id: wallet };
    const read = (await readTo('me*bank.example')) as Extract<To, { is: 'ready' }>;
    const there = (await readSend())!;
    expect(await quoteSend({ now: there, coin: there.coins[0], typed: '3', to: read.to, memo: null })).toMatchObject({ ok: true, quote: { from: 'spending', note } });
  });

  it('nothing is moved out of the wallet in order to go back into it', async () => {
    holds('5', { usdc: units('5') });
    now.wallet = { XLM: units('10'), USDC: units('10') };
    for (const coin of ['XLM', 'USDC'] as const) expect((await check(coin, '12', wallet)).quoted).toEqual({ ok: false, why: 'That is more than you can send.' });
  });

  it('to one’s own spending address all of it is kept too', async () => {
    holds('50');
    now.wallet.XLM = units('10');
    const note = 'This address is your own. The money goes out and comes straight back, so only the network fee is spent.';
    for (const amount of ['3', '20']) expect((await check('XLM', amount, me.publicKey())).quoted).toMatchObject({ ok: true, quote: { keeps: now.xlm + units('10'), note } });
    // Out of a wallet that was never used, also what that does.
    await AsyncStorage.clear();
    now.made = false;
    expect((await check('XLM', '3', me.publicKey())).quoted).toMatchObject({ ok: true, quote: { from: 'wallet', note: expect.stringMatching(/^This address is your own\..* This first payment links your wallet/) } });
  });

  it('says no in the check, before the passkey, when the XLM for all of a first payment is not free', async () => {
    for (const [address, needs] of [[shop, '0.15'], [contract, '0.2']] as const) {
      holds(formatUnits(units(needs) - 1n), { made: false });
      now.wallet.USDC = units('5');
      expect(await pay('USDC', '2', address)).toBe(
        `Your spending account needs ${needs} XLM to spare for this, and it has ${formatUnits(units(needs) - 1n)}. Nothing was sent. Send at least 0.0000001 XLM to ${me.publicKey()} first.`,
      );
    }
    expect(mockPrompt).not.toHaveBeenCalled();
    expect(deploy).not.toHaveBeenCalled();
  });

  it('pays with exactly that much, and names the fee for what it does', async () => {
    const cases = [
      ['0.15', false, shop, 'About 0.1 XLM this first time, never more than 0.5 XLM'],
      ['0.2', false, contract, 'About 0.15 XLM this first time, never more than 0.5 XLM'],
      ['0.03', true, shop, 'Usually less than 0.02 XLM, never more than 0.5 XLM'],
      ['0.08', true, contract, 'Usually less than 0.06 XLM, never more than 0.5 XLM'],
    ] as const;
    for (const [xlm, made, address, fee] of cases) {
      await AsyncStorage.clear();
      holds(xlm, { made });
      now.wallet.USDC = units('5');
      expect(await pay('USDC', '2', address)).toEqual([fee, ...(made ? [] : ['wallet made']), '2 USDC paid']);
    }
  });

  it('says what a first payment does and costs, also when the network did not say whether it is one', async () => {
    const cases = [
      [false, true, shop, 'About 0.1 XLM this first time, never more than 0.5 XLM', 'This first payment links your wallet to this app for good. The website can then no longer move what is in the wallet.'],
      [false, false, shop, 'Usually less than 0.02 XLM, about 0.1 more the first time you use this wallet, never more than 0.5 XLM', LINKS],
      [false, false, contract, 'Usually less than 0.06 XLM, about 0.1 more the first time you use this wallet, never more than 0.5 XLM', LINKS],
      [true, true, shop, 'Usually less than 0.02 XLM, never more than 0.5 XLM', null],
    ] as const;
    for (const [made, answered, address, fee, note] of cases) {
      holds('0.2', { made });
      now.wallet.USDC = units('5');
      answers.made = answered;
      expect((await check('USDC', '2', address)).quoted).toMatchObject({ ok: true, quote: { from: 'wallet', fee, note } });
    }
  });

  it('and every page that moves money knows whether that may be the wallet’s first use', async () => {
    for (const [made, answered] of [[true, true], [false, true], [false, false]]) {
      await AsyncStorage.clear();
      holds('1', { made });
      answers.made = answered;
      expect([(await readSend())!.unmade, (await readMoney())!.unmade]).toEqual([false, false]);
      now.wallet.USDC = units('5');
      expect([(await readSend())!.unmade, (await readMoney())!.unmade]).toEqual([!made, !made]);
    }
  });

  it('knows whether the spending account is open, also of one with no XLM for which somebody else keeps the reserve', async () => {
    holds('1');
    now = { ...now, xlm: 0n };
    expect(await readSend()).toMatchObject({ unopened: false, coins: [{ code: 'XLM', account: 0n }] });
    open = false;
    expect(await readSend()).toMatchObject({ unopened: true, coins: [{ code: 'XLM', account: 0n }] });
  });

  it('a coin whose sum in the wallet could not be read stays in the list', async () => {
    holds('3');
    const list = async () => {
      const { coins, walletRead } = (await readSend())!;
      return [walletRead, ...coins.map(({ code }) => code)];
    };
    // Nothing of it is anywhere.
    expect(await list()).toEqual([true, 'XLM']);
    // The account is looked at first, and then the wallet for each coin.
    silentIn = 3;
    expect(await list()).toEqual([false, 'XLM', 'USDC']);
  });

  it('does not refuse a made wallet with little XLM for an answer that did not come', async () => {
    holds('0.03');
    now.wallet.USDC = units('5');
    answers.made = false;
    const { quoted } = await check('USDC', '2');
    expect(why(await send((quoted as { quote: Parameters<typeof send>[0] }).quote, deploy, () => {}))).toBe('sent');
    expect(steps).toEqual(['2 USDC paid']);
  });

  it('sends nothing for a wallet that turns out not to be made, when there is too little XLM for that', async () => {
    holds('0.05', { made: false });
    now.wallet.USDC = units('5');
    answers.made = false;
    const { quoted } = await check('USDC', '2');
    for (const answered of [false, true]) {
      answers.made = answered;
      expect(why(await send((quoted as { quote: Parameters<typeof send>[0] }).quote, deploy, () => {}))).toContain('needs 0.15 XLM to spare for this, and it has 0.05. Nothing was sent.');
      expect(steps).toEqual([]);
    }
  });

  it('with less than a payment out of a made wallet needs, says how much that is', async () => {
    holds('0.0299999');
    now.wallet.USDC = units('5');
    expect(await pay('USDC', '2')).toContain('needs 0.03 XLM to spare for this, and it has 0.0299999.');
    holds('0.0799999');
    now.wallet.USDC = units('5');
    expect(await pay('USDC', '2', contract)).toContain('needs 0.08 XLM to spare for this, and it has 0.0799999.');
  });

  it('out of the spending account, keeps back what the network can take for it and names that', async () => {
    holds('0.01', { usdc: units('5') });
    expect(await pay('USDC', '2')).toEqual(['At most 0.01 XLM', '2 USDC paid']);
    holds('0.0099999', { usdc: units('5') });
    expect(await pay('USDC', '2')).toContain('needs 0.01 XLM to spare for this, and it has 0.0099999.');
    // A contract that never held the coin asked for 0.0443065 XLM, and 0.01 is offered beside it.
    holds('0.075', { usdc: units('5') });
    expect((await check('USDC', '2', contract)).quoted).toMatchObject({ ok: true, quote: { from: 'spending', fee: 'Usually less than 0.06 XLM, never more than 0.5 XLM' } });
    holds('0.0749999', { usdc: units('5') });
    expect((await check('USDC', '2', contract)).quoted).toMatchObject({ ok: false, why: expect.stringContaining('needs 0.075 XLM to spare for this, and it has 0.0749999.') });
  });

  it.each([true, false])('needs one move for XLM that only the spending account can send (wallet made: %s)', async (made) => {
    holds('3', { made });
    now.wallet.XLM = units('6');
    const memo = { text: '104', type: 'text' };
    const { there, quoted } = await check('XLM', '8', shop, memo);
    expect(quoted).toMatchObject({ ok: false, why: '5.01 XLM of this is still in your wallet. Move it first, then send.' });
    const amount = toMove(there, 'XLM', (quoted as { move: bigint }).move);
    expect(why(await moveFromWallet(there, { coin: 'XLM', amount, deploy }, () => {}))).toBe('sent');
    const again = await check('XLM', '8', shop, memo);
    expect(again.quoted).toMatchObject({ ok: true });
    expect(why(await send((again.quoted as { quote: Parameters<typeof send>[0] }).quote, deploy, () => {}))).toBe('sent');
    expect(steps).toEqual([...(made ? [] : ['wallet made']), `${made ? '5.04' : '5.16'} XLM moved`, '8 XLM paid']);
  });

  it('has XLM moved for a payment only when that is enough for it, with what the move takes', async () => {
    const memo = { text: '104', type: 'text' };
    for (const [made, most] of [[true, '8.96'], [false, '8.84']] as const) {
      await AsyncStorage.clear();
      steps = [];
      holds('3', { made });
      now.wallet.XLM = units('6');
      const { there, quoted } = await check('XLM', most, shop, memo);
      const amount = toMove(there, 'XLM', (quoted as { move: bigint }).move);
      expect(why(await moveFromWallet(there, { coin: 'XLM', amount, deploy }, () => {}))).toBe('sent');
      expect((await check('XLM', most, shop, memo)).quoted).toMatchObject({ ok: true });
      expect(steps).toEqual([...(made ? [] : ['wallet made']), '6 XLM moved']);

      await AsyncStorage.clear();
      holds('3', { made });
      now.wallet.XLM = units('6');
      expect((await check('XLM', `${most}00001`, shop, memo)).quoted).toEqual({ ok: false, why: 'That is more than you can send.' });
    }
  });

  it('moves no more than there is, and of USDC no more than is missing', async () => {
    holds('3', { usdc: units('1') });
    now.wallet = { XLM: units('5.02'), USDC: units('6') };
    const there = (await readSend())!;
    expect(toMove(there, 'XLM', units('5.01'))).toBe(units('5.02'));
    expect(toMove(there, 'USDC', units('4'))).toBe(units('4'));
  });
});
