/** What each service does around the sending: what it keeps, how it ends, and what it says. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Account, Horizon, Keypair, StrKey, rpc } from '@stellar/stellar-sdk';

const mockKey = Keypair.random();
let mockAccount: string | null = mockKey.publicKey();
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockAccount }));
jest.mock('../../lib/walletStore', () => ({
  getWalletAddress: async () => null,
  getSignerSecret: async () => mockKey.secret(),
  getPasskeyId: async () => 'AAAA',
  getPasskeyPublicKey: async () => `04${'11'.repeat(64)}`,
}));
const mockPrompt = jest.fn(async () => {});
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPrompt(), assertWithPrf: jest.fn() }));
const mockSend = jest.fn();
jest.mock('../../shared/lib/sorobanTx', () => ({ ...jest.requireActual('../../shared/lib/sorobanTx'), signAndSubmitSorobanXdr: (...args: unknown[]) => mockSend(...args) }));
jest.mock('../../shared/lib/perps', () => ({
  ...jest.requireActual('../../shared/lib/perps'),
  buildOpenXdr: jest.fn(async () => 'open'),
  buildCloseXdr: jest.fn(async () => 'close'),
  readReturned: jest.fn(async () => 7n),
}));
const mockOutcome = jest.fn();
jest.mock('../../shared/lib/depositsPaid', () => ({ ...jest.requireActual('../../shared/lib/depositsPaid'), outcomeOf: (...args: unknown[]) => mockOutcome(...args) }));
const mockMove = jest.fn();
jest.mock('../../shared/lib/yield/move', () => ({ ...jest.requireActual('../../shared/lib/yield/move'), moveAll: (...args: unknown[]) => mockMove(...args) }));
const mockPays = jest.fn();
const mockBuys = jest.fn();
jest.mock('../../shared/lib/v2/agentLimits', () => ({
  ...jest.requireActual('../../shared/lib/v2/agentLimits'),
  agentPays: (...args: unknown[]) => mockPays(...args),
  agentBuys: (...args: unknown[]) => mockBuys(...args),
}));

import { hydrateNetwork } from '../../lib/network';
import { NOTIFIED_MOVEMENTS_KEY, __resetNotifiedMovementsForTest } from '../../lib/notifiedMovements';
import { deviceStore } from '../../shared/lib/deviceStore';
import { VEIL_SERVER } from '../../shared/lib/onPhone';
import { requirePasskey } from '../../shared/lib/passkeyAuth';
import { TransactionFailedError } from '../../shared/lib/txFailed';
import { UnconfirmedTransactionError } from '../../shared/lib/txUnconfirmed';
import * as agent from '../agent';
import * as perps from '../perps';
import { send, type SendQuote } from '../send';
import * as lending from '../yield';

const HASH = 'cd'.repeat(32);
const ticket = { network: 'testnet' as const, account: mockKey.publicKey() };
const quote: perps.OpenQuote = { ...ticket, info: perps.PERPS_MARKETS[1], side: 'short', leverage: 3, margin: 20_000_000n, preview: {} as never };
const nothing = () => {};

beforeAll(() => hydrateNetwork());
beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  for (const mock of [mockSend, mockOutcome, mockMove, mockPays, mockBuys]) mock.mockReset();
  mockPrompt.mockReset().mockResolvedValue(undefined);
  for (const key of deviceStore.keys()) deviceStore.remove(key);
});
afterEach(() => jest.restoreAllMocks());

/** Sends as lib/sorobanTx.ts does: its hash is given just before, and then `end`. */
const sending = (end: () => unknown) => async ({ onSending }: { onSending: (it: object) => void }) => {
  onSending({ hash: HASH, validUntil: 1_900_000_000 });
  return end();
};

describe('a trade', () => {
  it('is written down before it is sent, and let go of when it went through', async () => {
    let kept: string[] = [];
    mockSend.mockImplementation(sending(() => {
      kept = deviceStore.keys();
      return HASH;
    }));
    expect(await perps.openPosition(quote, nothing)).toMatchObject({ is: 'sent', hash: HASH, value: { id: 7n } });
    expect(kept).toEqual([`veil_perps_sent:testnet:${ticket.account}`]);
    expect(deviceStore.keys()).toEqual([]);
  });

  it('that is not confirmed holds up the next, until the network says what became of it', async () => {
    mockSend.mockImplementation(sending(() => { throw new UnconfirmedTransactionError('timed out', HASH, 1_900_000_000); }));
    expect(await perps.openPosition(quote, nothing)).toMatchObject({ is: 'unknown', hash: HASH });
    mockSend.mockClear();
    mockPrompt.mockClear();
    expect(await perps.openPosition(quote, nothing)).toEqual({ is: 'refused', message: perps.WAITING });
    expect(await perps.closePosition({ info: quote.info, pair: 'BTC-USD', id: 1n } as never, ticket, nothing)).toEqual({ is: 'refused', message: perps.WAITING });
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockPrompt).not.toHaveBeenCalled();

    mockOutcome.mockResolvedValueOnce(null).mockResolvedValueOnce('refused');
    expect(await perps.settleTrade(ticket)).toBe('not-yet');
    expect(await perps.settleTrade(ticket)).toBe('did-not');
    expect(await perps.settleTrade(ticket)).toBe('nothing');
    mockSend.mockImplementation(sending(() => HASH));
    expect((await perps.openPosition(quote, nothing)).is).toBe('sent');
  });

  it('is not sent when the phone cannot write it down', async () => {
    jest.spyOn(deviceStore, 'set').mockImplementation(() => { throw new Error('disk full'); });
    const went = jest.fn(() => HASH);
    mockSend.mockImplementation(sending(went));
    expect((await perps.openPosition(quote, nothing)).is).toBe('refused');
    expect(went).not.toHaveBeenCalled();
  });

  it('says in words why the market refused it', async () => {
    mockSend.mockImplementation(sending(() => { throw new TransactionFailedError('It did not go through.', 'FAILED | sceContract=5'); }));
    expect(await perps.openPosition(quote, nothing)).toEqual({
      is: 'refused',
      message: 'The pool cannot back a position this large right now. Put in less, or choose lower leverage.',
    });
    expect(deviceStore.keys()).toEqual([]);
  });
});

describe('a payment', () => {
  const [wallet, somebody] = [3, 4].map((of) => StrKey.encodeContract(Buffer.alloc(32, of)));
  const pay = (address: string) => {
    const to = { address, kind: 'contract', name: null, request: null, behind: null };
    return send({ ...ticket, wallet, to, asset: { code: 'XLM', issuer: null }, amount: 50_000_000n, memo: null, from: 'spending', opens: false, numbered: null } as unknown as SendQuote, jest.fn(), nothing);
  };

  it('into one’s own wallet is no news, whoever tells of it first, and one to somebody else is', async () => {
    const told = async () => {
      await new Promise((done) => setTimeout(done, 5));
      return JSON.parse((await AsyncStorage.getItem(NOTIFIED_MOVEMENTS_KEY))!) as string[];
    };
    __resetNotifiedMovementsForTest();
    await AsyncStorage.setItem(NOTIFIED_MOVEMENTS_KEY, JSON.stringify(['before']));
    jest.spyOn(rpc.Server.prototype, 'getAccount').mockImplementation(async () => new Account(ticket.account, '1'));
    jest.spyOn(Horizon.Server.prototype, 'fetchTimebounds').mockResolvedValue({ minTime: 0, maxTime: 1_900_000_000 });
    mockSend.mockImplementation(sending(() => HASH));
    expect(await pay(somebody)).toMatchObject({ is: 'sent', hash: HASH });
    expect(await told()).toEqual(['before']);
    expect(await pay(wallet)).toMatchObject({ is: 'sent', hash: HASH });
    expect(await told()).toEqual(['before', HASH]);
  });
});

describe('a move between places', () => {
  const from = { kind: 'pool' as const, id: 'A', asset: 'U' };
  const to = { kind: 'vault' as const, id: 'B', asset: 'U' };
  const end = async (result: object) => {
    const seen: string[] = [];
    mockMove.mockImplementation(async () => {
      await requirePasskey();
      return result;
    });
    const ended = await lending.move(ticket, from, to, ({ is }) => seen.push(is));
    return { ended, seen };
  };

  it('that went through is sent', async () => {
    const { ended, seen } = await end({ status: 'moved', amount: 5n, withdrawHash: 'a', depositHash: HASH, invested: null });
    expect(ended).toMatchObject({ is: 'sent', hash: HASH });
    expect(seen).toEqual(['checking', 'passkey', 'sending', 'sent']);
  });

  it('that stopped half way says where the money is, and is not called refused', async () => {
    const { ended, seen } = await end({ status: 'deposit-failed', withdrawHash: 'a', error: 'x', unfinished: { to, amount: 5n }, sent: null });
    expect(ended).toMatchObject({ is: 'half', message: expect.stringContaining('is in your spending account') });
    expect(seen).toEqual(['checking', 'passkey', 'sending', 'half']);
  });

  it('whose first part is not confirmed is not known, and one that never left is refused', async () => {
    const { ended } = await end({ status: 'withdraw-unconfirmed', error: 'x', sent: { hash: HASH, validUntil: 5 } });
    expect(ended).toMatchObject({ is: 'unknown', hash: HASH, until: 5 });
    expect((await end({ status: 'withdraw-failed', error: 'The pool is full.' })).ended).toEqual({ is: 'refused', message: 'The pool is full.' });
  });
});

describe('an agent', () => {
  const visit = { session: {}, wallet: 'C', shops: [], veilPays: true, key: { limitXlm: 2, removed: false } } as unknown as agent.Visit;
  const shop = { name: 'Cafe', address: 'G' };

  it('is told no by the wallet, which is no error', async () => {
    mockPays.mockResolvedValue({ done: false, refusal: 'over-limit' });
    expect(await agent.agentPay(visit, 'G', nothing)).toEqual({ is: 'wallet-refused', refusal: 'over-limit', message: expect.stringContaining('limit for the day') });
  });

  it('buys at Veil’s own server, and one whose answer got lost is not known', async () => {
    mockBuys.mockResolvedValueOnce({ done: true, item: 'Soup', hash: HASH, feeXlm: 0 });
    expect(await agent.agentBuy(visit, shop, nothing)).toMatchObject({ is: 'sent', value: { item: 'Soup' } });
    expect(mockBuys).toHaveBeenLastCalledWith(visit.session, shop, VEIL_SERVER);
    mockBuys.mockRejectedValueOnce(new Error('The shop did not answer, so the payment may still have gone through. Look at your activity first.'));
    expect(await agent.agentBuy(visit, shop, nothing)).toMatchObject({ is: 'unknown', hash: null });
    mockPays.mockRejectedValueOnce(new TypeError('Network request failed'));
    expect(await agent.agentPay(visit, 'G', nothing)).toMatchObject({ is: 'unknown', hash: null });
  });
});
