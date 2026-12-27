/** Receive and "Who paid?": one's own address, and each person with theirs. */
import { act, byId, byLabel, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import { Account, Keypair, MuxedAccount, StrKey } from '@stellar/stellar-sdk';
import { Share } from 'react-native';

const mockMe = Keypair.random().publicKey();
const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { back: jest.fn(), canGoBack: () => true, replace: jest.fn(), setParams: jest.fn(), push: (to: string) => mockPush(to) };
  return { useRouter: () => router, useFocusEffect: (f: () => void) => useEffect(f, [f]), useLocalSearchParams: () => mockParams };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined), impactAsync: jest.fn(async () => undefined), ImpactFeedbackStyle: { Light: 'light' } }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => undefined) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
let mockNetwork = 'testnet';
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children(mockNetwork) }));
const mockWallet = StrKey.encodeContract(Buffer.alloc(32, 9));
let mockMine: { is: string; address?: string } = { is: 'spending', address: mockMe };
let mockSource = 'prf';
jest.mock('../services/read', () => ({ ...jest.requireActual('../services/read'), spendingAccount: jest.fn(async () => mockMe), whereImPaid: async () => mockMine }));
jest.mock('../lib/walletStore', () => ({ ...jest.requireActual('../lib/walletStore'), getWalletAddress: async () => mockWallet }));
jest.mock('../lib/feePayerSource', () => ({ ...jest.requireActual('../lib/feePayerSource'), getFeePayerInfo: async () => ({ address: mockMe, source: mockSource }) }));
const mockReadiness = jest.fn();
jest.mock('../lib/receiveReadiness', () => ({ ...jest.requireActual('../lib/receiveReadiness'), checkReceiveReadiness: () => mockReadiness() }));
const mockTurnOn = jest.fn();
jest.mock('../lib/enableUsdc', () => ({ ...jest.requireActual('../lib/enableUsdc'), enableUsdc: () => mockTurnOn() }));
const mockNow = jest.fn();
const mockMakes = jest.fn();
const mockRemoves = jest.fn();
const mockRenames = jest.fn();
let mockTakes = { open: true, can: ['XLM', 'USDC'], not: ['EURC'] };
let mockLost: string | null = null;
jest.mock('../services/deposits', () => ({
  ...jest.requireActual('../services/deposits'),
  keptDeposits: async () => mockNow(),
  readDepositsNow: async () => mockNow(),
  looksEvery: async () => 5_000,
  readPayableIn: async () => mockTakes,
  keyMayBeLost: async () => mockLost,
  makeAddress: (...a: unknown[]) => mockMakes(...a),
  removeAddress: (...a: unknown[]) => mockRemoves(...a),
  renameAddress: (...a: unknown[]) => mockRenames(...a),
}));

import ReceiveRoute from '../app/receive';
import { FeePayerShort } from '../lib/feePayerCheck';
import { count, firstOpen, receipt, standing, stillToCome, type One } from '../components/money/people';

const units = (n: number) => BigInt(Math.round(n * 1e7));
const at = new Date(Date.now() - 60_000).toISOString();
const person = (name: string, id: string, paid: number | null, asks: number | null = 5, on = mockMe, when = at): One => {
  const deposits = paid === null ? [] : [{ eventId: id, txHash: 'ab', ledger: 1, at: when, from: mockMe, to: on, asset: 'XLM' as const, amount: units(paid), id }];
  const state = paid === null ? 'waiting' : asks === null || paid === asks ? 'paid' : paid < asks ? 'part' : 'over';
  const address = new MuxedAccount(new Account(on, '0'), id).accountId();
  return {
    address: { kind: 'account', on, id, address, name, note: '', madeAt: 1, fromLedger: 1, asset: asks === null ? null : 'XLM', amount: asks === null ? null : units(asks) },
    link: `https://app.useveilapp.xyz/pay/${address}?n=testnet`,
    cameIn: { state, deposits, totals: paid === null ? {} : { XLM: units(paid) }, others: [] },
  };
};
const list = (...addresses: One[]) => ({ network: 'testnet', account: mockMe, addresses, unknown: [], look: 'all', kept: true });

const drawn: ReturnType<typeof draw>[] = [];
const settle = async (times = 8) => {
  for (let i = 0; i < times; i++) await act(async () => new Promise((ok) => setTimeout(ok, 15)));
};
const open = async (phone?: typeof SMALL) => {
  const tree = draw(<ReceiveRoute />, phone);
  drawn.push(tree);
  await settle();
  return tree;
};
/** Receive with its card pulled up. */
const who = async (phone?: typeof SMALL) => {
  mockParams = { card: 'who' };
  const tree = await open(phone);
  const stack = byId(tree, 'stack');
  if (stack) act(() => stack.props.onLayout({ nativeEvent: { layout: { height: phone ? 560 : 727 } } }));
  await settle(2);
  return tree;
};

beforeEach(() => {
  mockParams = {};
  mockNetwork = 'testnet';
  mockMine = { is: 'spending', address: mockMe };
  mockSource = 'prf';
  mockTakes = { open: true, can: ['XLM', 'USDC'], not: ['EURC'] };
  mockLost = null;
  jest.clearAllMocks();
  mockReadiness.mockResolvedValue({ state: 'ready' });
  mockNow.mockReturnValue(list(person('Ada', '4', null), person('Chidi', '3', null), person('Bola', '2', 5), person('Kemi', '1', 5)));
});
afterEach(() => act(() => drawn.splice(0).forEach((tree) => tree.unmount())));

describe('in words', () => {
  it('says how each one stands', () => {
    expect(standing(person('A', '1', null))).toBe('Waiting for 5 XLM');
    expect(standing(person('A', '1', null, null))).toBe('Waiting');
    expect(standing(person('A', '1', 5))).toBe('Paid 5 XLM');
    expect(standing(person('A', '1', 7))).toBe('Paid more than asked');
    expect(standing(person('A', '1', 2, null))).toBe('Paid 2 XLM');
    expect(standing(person('A', '1', 2))).toBe('Part paid');
    expect(stillToCome(person('A', '1', 2))).toBe('2 XLM came in, 3 XLM still to come.');
    expect(receipt(person('A', '1', 7))).toContain('You asked for 5 XLM.');
    expect(count([person('A', '1', 5), person('B', '2', 2)])).toBe('1 of 2 paid');
  });
  it('opens the newest who paid, or else the newest who was asked', () => {
    const old = new Date(Date.now() - 9e6).toISOString();
    expect(firstOpen([person('Ada', '3', null), person('Bola', '2', 5, 5, mockMe, old), person('Kemi', '1', 5)])).toBe('1');
    expect(firstOpen([person('Ada', '3', null), person('Bola', '2', null)])).toBe('3');
    expect(firstOpen([])).toBeNull();
  });
});

describe('Receive', () => {
  it.each([undefined, SMALL])('shows the whole address, its network, and the card', async (phone) => {
    const tree = await open(phone);
    const words = wordsOf(tree);
    expect(words.join('')).toContain(mockMe.match(/.{4}/g)!.join(''));
    expect(words).toContain('For the test network only.');
    expect(byLabel(tree, 'Who paid?. Give each person their own address. 2 of 4 paid.') ?? byLabel(tree, 'Who paid? Give each person their own address. 2 of 4 paid.')).toBeDefined();
    press(tree, 'receive-copy');
    await settle(1);
    expect(jest.requireMock('expo-clipboard').setStringAsync).toHaveBeenCalledWith(mockMe);
  });
  it('says what cannot come in, with the way to change it', async () => {
    mockReadiness.mockResolvedValue({ state: 'needs-trustline' });
    expect(byId(await open(), 'receive-usdc')).toBeDefined();
  });
  it('keeps on the page why USDC was not turned on, with the address in it, until the next try', async () => {
    mockReadiness.mockResolvedValue({ state: 'needs-trustline' });
    const short = new FeePayerShort(mockMe, 0.1, 0.51);
    mockTurnOn.mockRejectedValueOnce(short);
    const tree = await open();
    press(tree, 'receive-usdc');
    await settle(2);
    expect(byId(tree, 'receive-no')).toBeDefined();
    expect(wordsOf(tree).filter((words) => words === short.message)).toHaveLength(1);
    mockTurnOn.mockReturnValueOnce(new Promise(() => undefined));
    press(tree, 'receive-usdc');
    await settle(1);
    expect(byId(tree, 'receive-no')).toBeUndefined();
  });
  it('says above the address that it would be lost with this phone, and only then', async () => {
    expect(byId(await open(), 'receive-only-here')).toBeUndefined();
    mockSource = 'random';
    const tree = await open();
    expect(wordsOf(tree).join(' ')).toContain('This address is not backed up');
    press(tree, 'receive-only-here');
    expect(mockPush).toHaveBeenCalledWith('/settings/recovery');
  });
  it('a wallet without the key of its spending account shows its own address and how to get one, and never that there is none', async () => {
    mockMine = { is: 'wallet', address: mockWallet };
    const tree = await open();
    const words = wordsOf(tree).join(' ');
    expect(words).not.toContain('There is no wallet');
    expect(words).toContain('Most apps and exchanges cannot pay it');
    press(tree, 'receive-copy');
    await settle(1);
    expect(jest.requireMock('expo-clipboard').setStringAsync).toHaveBeenCalledWith(mockWallet);
    press(tree, 'receive-sign-in');
    expect(mockPush).toHaveBeenCalledWith('/login');
    mockMine = { is: 'none' };
    expect(wordsOf(await open()).join(' ')).toContain('There is no wallet on this phone');
  });
  it('a code that asks for test money says that it is for the test network, and one for real money needs no word', async () => {
    mockParams = { amount: '5' };
    const codeOf = async () => (await open()).root.findAll((one) => typeof one.props.value === 'string' && one.props.value.startsWith('web+stellar:'))[0].props.value as string;
    expect(new URLSearchParams((await codeOf()).split('?')[1]).get('network_passphrase')).toBe('Test SDF Network ; September 2015');
    mockNetwork = 'mainnet';
    expect(await codeOf()).not.toContain('network_passphrase');
  });
  it('has the card with real money too, and none for a wallet without the key of its spending account', async () => {
    mockNetwork = 'mainnet';
    const tree = await open();
    expect(wordsOf(tree)).toContain('For mainnet only.');
    expect(tree.root.findAll((one) => typeof one.props.accessibilityLabel === 'string' && one.props.accessibilityLabel.startsWith('Who paid?')).length).toBeGreaterThan(0);
    mockMine = { is: 'wallet', address: mockWallet };
    const bare = await open();
    expect(bare.root.findAll((one) => typeof one.props.accessibilityLabel === 'string' && one.props.accessibilityLabel.startsWith('Who paid?'))).toEqual([]);
  });
});

describe('Who paid?', () => {
  it('begins with one sentence and one button', async () => {
    mockNow.mockReturnValue(list());
    const tree = await who();
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Give each person their own address', 'Make the first one']));
    expect(wordsOf(tree)).not.toContain('Read a saved list');
    mockMakes.mockResolvedValue({ ok: false, why: 'Your spending account is not on Stellar yet.' });
    press(tree, 'who-first');
    await settle(2);
    // For somebody who had one before, it is one step in.
    expect(wordsOf(tree)).toContain('Read a saved list');
    act(() => byId(tree, 'new-name')!.props.onChangeText('Tunde'));
    act(() => byId(tree, 'new-amount')!.props.onChangeText('5'));
    press(tree, 'new-make');
    await settle(2);
    expect(mockMakes).toHaveBeenCalledWith({ name: 'Tunde', asset: 'XLM', amount: '5' });
    expect(wordsOf(tree)).toContain('Your spending account is not on Stellar yet.');
    mockMakes.mockResolvedValue({ ok: true, kept: true, link: '', made: person('Tunde', '9', null).address });
    mockNow.mockReturnValue(list(person('Tunde', '9', null)));
    press(tree, 'new-make');
    await settle(3);
    act(() => byId(tree, 'stack')!.props.onLayout({ nativeEvent: { layout: { height: 727 } } }));
    expect(byId(tree, 'person-9')).toBeDefined();
    expect(wordsOf(tree)).toContain('Share Tunde’s pay link');
  });

  describe('with real money', () => {
    const real = (...people: One[]) => ({ ...list(...people), network: 'mainnet' });
    const form = async () => {
      mockNetwork = 'mainnet';
      mockNow.mockReturnValue(real());
      const tree = await who();
      press(tree, 'who-first');
      await settle(2);
      return tree;
    };

    it('says before the first one that the money is real, and what to know', async () => {
      mockNetwork = 'mainnet';
      mockNow.mockReturnValue(real());
      const tree = await who();
      expect(wordsOf(tree).join(' ')).toContain('This is for real money. It is new, so begin with a small amount.');
      press(tree, 'who-facts');
      await settle(1);
      const facts = wordsOf(tree).join(' ');
      for (const fact of ['at most 10 XLM, USDC or EURC at a time', 'without a name: look for it in Activity', 'The names are on this phone and nowhere else', 'you can use it at once']) expect(facts).toContain(fact);
    });

    it('an account that is not open gets its address to fill, in place of the form', async () => {
      mockTakes = { open: false, can: [], not: ['XLM', 'USDC', 'EURC'] };
      const tree = await form();
      expect(byId(tree, 'new-make')).toBeUndefined();
      expect(wordsOf(tree).join(' ')).toContain('Send it about 2 XLM. Up to 1.5 of that is locked there once you add USDC');
      press(tree, 'new-copy');
      await settle(1);
      expect(jest.requireMock('expo-clipboard').setStringAsync).toHaveBeenCalledWith(mockMe);
      mockTakes = { open: true, can: ['XLM'], not: ['USDC', 'EURC'] };
      press(tree, 'new-look');
      await settle(2);
      expect(byId(tree, 'new-make')).toBeDefined();
    });

    it('one that cannot hold USDC says so, with the way to Coins', async () => {
      mockTakes = { open: true, can: ['XLM'], not: ['USDC', 'EURC'] };
      const tree = await form();
      expect(wordsOf(tree).join(' ')).toContain('A payment in USDC or EURC would be refused until you add it in Coins.');
      press(tree, 'new-add-usdc');
      expect(mockPush).toHaveBeenCalledWith('/assets');
    });

    it('a key that may be lost is said each time, with the way to secure it', async () => {
      mockLost = 'The key is on this phone alone.';
      const tree = await form();
      expect(wordsOf(tree)).toContain('The key is on this phone alone.');
      press(tree, 'new-secure');
      expect(mockPush).toHaveBeenCalledWith('/settings/recovery');
    });

    it('says of a larger sum that somebody with Veil pays it in parts', async () => {
      const tree = await form();
      act(() => byId(tree, 'new-amount')!.props.onChangeText('10'));
      expect(byId(tree, 'new-parts')).toBeUndefined();
      act(() => byId(tree, 'new-amount')!.props.onChangeText('25'));
      expect(wordsOf(tree).join(' ')).toContain('pays at most 10 XLM at a time');
    });

    it('says which network an address is for, and that money for an unknown number is there all the same', async () => {
      mockNetwork = 'mainnet';
      mockNow.mockReturnValue({ ...real(person('Ada', '4', null)), unknown: person('X', '9', 3).cameIn.deposits });
      const words = wordsOf(await who()).join(' ');
      expect(words).toContain('Mainnet only. The pay link says how to pay.');
      expect(words).toContain('not on this list. The money is yours either way.');
    });
  });

  it.each([undefined, SMALL])('keeps the ones who paid apart, in words too, and shows a paid address only when asked', async (phone) => {
    const tree = await who(phone);
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Kemi', 'Paid 5 XLM', 'Ada', 'Waiting for 5 XLM', '+5 XLM']));
    expect(byId(tree, 'person-code')).toBeUndefined();
    press(tree, 'address-again');
    expect(byId(tree, 'person-code')).toBeDefined();
    expect(wordsOf(tree)).toContain('This one was paid already. If somebody pays it again, you are paid twice.');
    const sheet = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    press(tree, 'person-4-strip');
    press(tree, 'share-link');
    expect(sheet).toHaveBeenCalledWith({ message: expect.stringContaining('/pay/M') });
  });

  it('opens on the newest who paid by what Stellar says, not only by what the phone kept, and stays there', async () => {
    const before = new Date(Date.now() - 9e6).toISOString();
    const kemi = person('Kemi', '1', 5, 5, mockMe, before);
    mockNow.mockReturnValueOnce({ ...list(person('Ada', '4', null), person('Chidi', '3', null), kemi), look: 'kept' });
    mockNow.mockReturnValue(list(person('Ada', '4', 5), person('Chidi', '3', null), kemi));
    const tree = await who();
    expect(byId(tree, 'person-4-strip')!.props.accessibilityState.expanded).toBe(true);
  });
  it('gives another name, and takes off the list only after a second word', async () => {
    mockRenames.mockResolvedValue({ ok: true });
    mockRemoves.mockResolvedValue({});
    const tree = await who();
    press(tree, 'person-4-strip');
    press(tree, 'address-more');
    act(() => byId(tree, 'rename-field')!.props.onChangeText('Ada O'));
    press(tree, 'rename-save');
    await settle(2);
    expect(mockRenames).toHaveBeenCalledWith('4', 'Ada O');
    press(tree, 'address-more');
    press(tree, 'remove');
    expect(mockRemoves).not.toHaveBeenCalled();
    expect(wordsOf(tree)).toContain('Take Ada off your list?');
    press(tree, 'remove-yes');
    await settle(2);
    expect(mockRemoves).toHaveBeenCalledWith('4');
  });

  it('does not give away an address whose key is not on this phone', async () => {
    const away = Keypair.random().publicKey();
    mockNow.mockReturnValue(list(person('Ada', '4', null, 5, away)));
    const tree = await who();
    expect(byId(tree, 'person-code')).toBeUndefined();
    expect(byId(tree, 'share-link')).toBeUndefined();
  });
  it('says when the network did not answer', async () => {
    mockNow.mockReturnValue({ ...list(person('Ada', '4', null)), look: 'failed' });
    expect(wordsOf(await who())).toContain('Stellar did not answer just now, so somebody may have paid since.');
  });
});
