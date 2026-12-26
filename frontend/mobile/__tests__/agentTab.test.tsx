import { act, byId, draw, press, SMALL, wordsOf, type Tree } from '../components/kit/testing';

import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import AgentScreen from '../app/(tabs)/agent';
import { keep, forgetVisit } from '../components/agent/visit';
import type { Visit } from '../services/agent';

const mockPush = jest.fn();
let mockNetwork = 'testnet';
const mockMe = Keypair.random();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn(), setParams: jest.fn() }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    useLocalSearchParams: () => ({}),
  };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../lib/activity', () => ({ getFeePayerAddress: async () => mockMe.publicKey() }));
jest.mock('../lib/walletStore', () => ({ ...jest.requireActual('../lib/walletStore'), getWalletAddress: async () => 'CWALLET' }));
const mockSend = jest.fn();
jest.mock('../lib/agentClient', () => ({ ...jest.requireActual('../lib/agentClient'), sendAgentMessage: (...args: unknown[]) => mockSend(...args) }));
const mockApprove = jest.fn();
jest.mock('../services/proposal', () => ({ ...jest.requireActual('../services/proposal'), approve: (...args: unknown[]) => mockApprove(...args) }));
const mockRead = jest.fn();
jest.mock('../services/agent', () => ({ ...jest.requireActual('../services/agent'), readVisit: () => mockRead() }));
jest.mock('../lib/network', () => {
  const real = jest.requireActual('../lib/network');
  return { ...real, getNetwork: () => real.NETWORKS[mockNetwork], getNetworkName: () => mockNetwork };
});

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
};
let tree: Tree;
const show = async (phone?: typeof SMALL) => {
  tree = draw(<AgentScreen />, phone);
  await settle();
};
const has = (words: string) => wordsOf(tree).join(' ').replace(/\s+/g, ' ').includes(words);
const type = (words: string) => act(() => tree.root.findAll((n) => n.props.testID === 'agent-field' && typeof n.props.onChangeText === 'function')[0].props.onChangeText(words));

beforeEach(() => {
  mockNetwork = 'testnet';
  for (const mock of [mockPush, mockSend, mockApprove, mockRead]) mock.mockReset();
  act(() => forgetVisit());
});
afterEach(() => act(() => tree.unmount()));

const payment = (from: string, source = from) =>
  new TransactionBuilder(new Account(source, '1'), { fee: '100', networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '5' }))
    .setTimeout(60)
    .build()
    .toXDR();

it('says that it has no key yet, and leads to where it gets one', async () => {
  await show(SMALL);
  expect(has('It has no key yet')).toBe(true);
  press(tree, 'agent-to-limits');
  expect(mockPush).toHaveBeenCalledWith('/dashboard?tool=agent-limits');
});

it('says what is left today', async () => {
  const visit = { session: {}, wallet: 'C', shops: [], veilPays: true, key: { limitXlm: 4, removed: false } } as unknown as Visit;
  mockRead.mockResolvedValue({ walletXlm: 18, list: [], received: {}, limits: { limitXlm: 4, spentXlm: 2, leftXlm: 2, recipients: [] } });
  act(() => keep({ visit }));
  await show();
  expect(has('2 of 4 XLM left today')).toBe(true);
});

it('promises no agent limits with real money, where they are closed', async () => {
  mockNetwork = 'mainnet';
  await show();
  expect(byId(tree, 'agent-to-limits')).toBeUndefined();
  expect(has('It prepares, you approve')).toBe(true);
});

it('asks what was typed, and leads to the screen where it is done', async () => {
  mockSend.mockResolvedValue({ response: 'I have filled it in.', swapIntent: { from: 'XLM', to: 'USDC', amount: '10' } });
  await show();
  type('Swap 10 XLM to USDC');
  press(tree, 'agent-send');
  await settle();
  expect(mockSend.mock.calls[0][0]).toMatchObject({ message: 'Swap 10 XLM to USDC', walletAddress: 'CWALLET', feePayerAddress: mockMe.publicKey(), history: [] });
  expect(has('I have filled it in.')).toBe(true);
  press(tree, 'agent-open');
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/swap', params: { from: 'XLM', to: 'USDC', amount: '10' } });
  mockSend.mockResolvedValue({ response: 'You are welcome.' });
  type('Thank you');
  press(tree, 'agent-send');
  await settle();
  expect(mockSend.mock.calls[1][0].history).toEqual([
    { role: 'user', content: 'Swap 10 XLM to USDC' },
    { role: 'assistant', content: 'I have filled it in.' },
  ]);
  press(tree, 'agent-clear');
  expect(byId(tree, 'agent-turn')).toBeUndefined();
});

it('says when there was no answer', async () => {
  mockSend.mockRejectedValue(new Error("Couldn't reach the agent. Check your connection and try again."));
  await show();
  press(tree, 'agent-example-0');
  await settle();
  expect(has("Couldn't reach the agent.")).toBe(true);
});

describe('a payment to approve', () => {
  it('shows what the transaction does, not what the assistant says of it, and sends it once', async () => {
    mockNetwork = 'mainnet';
    const xdr = payment(mockMe.publicKey());
    mockSend.mockResolvedValue({ response: 'Ready.', pendingTxXdr: xdr, pendingTxSummary: 'Send 1 XLM to Ada' });
    mockApprove.mockImplementation(async (_ticket: object, _xdr: string, told: (doing: object) => void) => told({ is: 'sent', network: 'mainnet', hash: 'ab', link: 'https://stellar.expert/x', value: undefined }));
    await show();
    press(tree, 'agent-example-1');
    await settle();
    expect(has('Send 5 XLM to')).toBe(true);
    expect(has('0.00001 XLM')).toBe(true);
    expect(has('Send 1 XLM to Ada')).toBe(false);
    press(tree, 'agent-approve');
    await settle();
    expect(mockApprove.mock.calls[0].slice(0, 2)).toEqual([{ network: 'mainnet', account: mockMe.publicKey() }, xdr]);
    expect(byId(tree, 'agent-sent')).toBeTruthy();
    expect(byId(tree, 'agent-approve')).toBeUndefined();
  });

  it('from somebody else’s account cannot be approved', async () => {
    mockNetwork = 'mainnet';
    mockSend.mockResolvedValue({ response: 'Ready.', pendingTxXdr: payment(Keypair.random().publicKey()) });
    await show();
    press(tree, 'agent-example-1');
    await settle();
    expect(byId(tree, 'agent-approve')).toBeUndefined();
    expect(has('This is not from your spending account')).toBe(true);
  });

  it('is for the real network, so on the test network Send opens instead', async () => {
    mockSend.mockResolvedValue({ response: 'Ready.', pendingTxXdr: payment(mockMe.publicKey()) });
    await show();
    press(tree, 'agent-example-1');
    await settle();
    expect(byId(tree, 'agent-approve')).toBeUndefined();
    press(tree, 'agent-open');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/send', params: { amount: '5', asset: 'XLM' } });
  });
});
