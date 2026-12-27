/** The two sheets that move money out of the wallet: the amount that is shown is the amount that moves, and what it costs is said first. */
import { Keypair } from '@stellar/stellar-sdk';

import { act, byId, draw, press, wordsOf } from '../testing';
import { MoveFirst } from '../../money/MoveFirst';
import { MoveMoney } from '../MoveMoney';
import { clearNetworkOverride, hydrateNetwork, setNetwork } from '../../../lib/network';
import { usdcIssuerFor } from '../../../lib/receiveReadiness';
import type { Coin, Money } from '../../../services/money';

jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'mainnet' }) }));
const mockDeploy = jest.fn();
jest.mock('../../WalletProvider', () => ({ useWallet: () => ({ wallet: { deploy: mockDeploy } }) }));
const mockMove = jest.fn();
jest.mock('../../../services/money', () => ({ ...jest.requireActual('../../../services/money'), moveFromWallet: (...a: unknown[]) => mockMove(...a) }));

const account = Keypair.random().publicKey();
const units = (n: number) => BigInt(Math.round(n * 1e7));
const FEE = 'The network fee is usually less than 0.02 XLM. It is about 0.1 XLM more the first time you use this wallet, and never more than 0.5 XLM.';
const ASIDE = 'Your spending account holds USDC for the first time. Stellar keeps 0.5 XLM of yours aside for it, and gives it back when you stop.';

const LINKS = 'The first time money leaves your wallet, the wallet is linked to this mobile app for good. The website can then no longer move what is in it.';

const money = (usdc: bigint | null): Money => ({ network: 'mainnet', account, spending: { usdc, xlm: units(0.6), there: true }, wallet: { XLM: units(5), USDC: units(15.1234567) } });
const onMoved = jest.fn();
const settle = () => act(async () => new Promise((ok) => setTimeout(ok, 5)));

beforeAll(() => hydrateNetwork());
beforeEach(async () => {
  await setNetwork('mainnet');
  onMoved.mockClear();
  mockMove.mockReset().mockResolvedValue({ is: 'sent' });
});
afterEach(() => clearNetworkOverride());

it.each([
  ['XLM', units(5), '5.00 XLM is ready to use.'],
  ['USDC', units(15.1234567), '15.12 USDC is ready to use.'],
] as [Coin, bigint, string][])('all of the %s in the wallet moves', async (coin, amount, said) => {
  const tree = draw(<MoveMoney money={money(0n)} coin={coin} onMoved={onMoved} />);
  expect(wordsOf(tree)).toContain(FEE);
  expect(wordsOf(tree)).not.toContain(ASIDE);
  press(tree, 'move');
  await settle();
  expect(mockMove).toHaveBeenCalledWith(expect.objectContaining({ account }), { coin, amount, deploy: mockDeploy }, expect.any(Function));
  expect(onMoved).toHaveBeenCalledWith(said);
});

it('says what Stellar keeps aside when USDC is moved for the first time', () => {
  expect(wordsOf(draw(<MoveMoney money={money(null)} coin="USDC" onMoved={onMoved} />))).toEqual(expect.arrayContaining([FEE, ASIDE]));
  expect(wordsOf(draw(<MoveMoney money={money(null)} coin="XLM" onMoved={onMoved} />))).not.toContain(ASIDE);
});

it('says what the first use of a wallet does for good, and of a later one nothing', () => {
  expect(wordsOf(draw(<MoveMoney money={{ ...money(0n), unmade: true }} coin="USDC" onMoved={onMoved} />))).toContain(LINKS);
  expect(wordsOf(draw(<MoveMoney money={money(0n)} coin="USDC" onMoved={onMoved} />))).not.toContain(LINKS);
});

describe('a part of it, for a payment', () => {
  const usdc = `USDC:${usdcIssuerFor('mainnet')}`;
  /** The wallet holds 5 XLM, and `missing` more is needed in the spending account. */
  const first = (coin: Coin, missing: number, { lines = [], unmade = false }: { lines?: string[]; unmade?: boolean } = {}) => {
    const xlm = { code: 'XLM', issuer: null, name: 'Stellar Lumens', account: 0n, spending: 0n, wallet: units(5), usd: null };
    return draw(<MoveFirst visible onClose={() => {}} ticket={{ network: 'mainnet', account, lines, unmade, coins: [xlm] }} coin={coin} move={units(missing)} why="A swap leaves from your spending account." onMoved={onMoved} />);
  };

  it.each([
    ['1.2645678 XLM, with what the move takes', 'XLM', 1.2345678, {}, '1.2645678'],
    ['the same with the making of the wallet', 'XLM', 1.2345678, { unmade: true }, '1.3845678'],
    ['no more XLM than there is', 'XLM', 4.99, {}, '5'],
    ['USDC, whose move is paid in XLM', 'USDC', 1.2345678, { lines: [usdc] }, '1.2345678'],
  ] as const)('%s, and that is what moves', async (_what, coin, missing, there, amount) => {
    const tree = first(coin, missing, { ...there } as { lines?: string[]; unmade?: boolean });
    expect(wordsOf(tree)).toEqual(expect.arrayContaining([`Move ${amount} ${coin}?`, FEE]));
    expect(wordsOf(tree)).not.toContain(ASIDE);
    press(tree, 'move-first-go');
    await settle();
    expect(mockMove).toHaveBeenCalledWith(expect.objectContaining({ account }), { coin, amount: units(Number(amount)), deploy: mockDeploy }, expect.any(Function));
    expect(onMoved).toHaveBeenCalledTimes(1);
    expect(byId(tree, 'move-first')).toBeDefined();
  });

  it('says what Stellar keeps aside when USDC is not turned on yet', () => {
    expect(wordsOf(first('USDC', 1))).toContain(ASIDE);
  });

  it('says what the first use of a wallet does for good', () => {
    expect(wordsOf(first('USDC', 1, { unmade: true }))).toContain(LINKS);
    expect(wordsOf(first('USDC', 1))).not.toContain(LINKS);
  });
});
