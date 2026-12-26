/** What an app asks to have signed: both ways it can ask show the same, and each request has its own answer. */
import { act, byId, draw, press, SMALL, wordsOf } from '../kit/testing';

import type { PermissionRequest } from '../../lib/dappBridge';
import { DappApprovalModal } from '../DappApprovalModal';
import { WalletConnectApprovalModal } from '../WalletConnectApprovalModal';

const mockApprove = jest.fn(async (_request: unknown, _digest?: string) => undefined);
const mockRead = jest.fn(async (_request: unknown): Promise<object> => CALL);
const CALL = { is: 'call', digest: 'what-was-read', details: { operationType: 'contract', contractAddress: 'C', functionName: 'deposit', unexplained: true, calls: [{ depth: 0, contract: 'C', method: 'deposit', args: [] }, { depth: 1, contract: 'CTOKEN', method: 'transfer', args: ['5'] }], moves: [{ does: 'move', amount: '2.5 XLM', to: 'CSHOP' }] } };
const mockReject = jest.fn(async (_request: unknown) => undefined);
let mockPending: object[] = [];
const TO = `G${'B'.repeat(55)}`;
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../lib/passkey', () => ({ registerPasskeySigner: () => () => undefined }));
jest.mock('../../hooks/useWalletConnect', () => ({ useWalletConnect: () => ({ pendingRequests: mockPending, sessions: [{ topic: 't', peer: { name: 'A shop', url: 'https://shop.example' } }] }) }));
jest.mock('../../lib/walletConnect', () => ({ approveWalletConnectRequest: (...a: [unknown, string]) => mockApprove(...a), readWalletConnectRequest: (r: unknown) => mockRead(r), rejectWalletConnectRequest: (r: unknown) => mockReject(r) }));

let now = 1_000_000;
beforeEach(() => {
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  mockPending = [];
  mockApprove.mockClear();
  mockReject.mockClear();
  mockRead.mockReset().mockResolvedValue(CALL);
});
afterEach(() => jest.restoreAllMocks());
const settle = () => act(async () => new Promise((ok) => setTimeout(ok, 10)));

const asks = (more: Partial<PermissionRequest>): PermissionRequest => ({ origin: 'https://app.example', name: 'My Bank', scope: 'transaction_signing', grantedAt: null, ...more }) as PermissionRequest;

it('shows the address of a site beside whatever it calls itself, and whole addresses', async () => {
  const answer = jest.fn();
  const tree = draw(<DappApprovalModal networkName="Stellar Testnet" onDecision={answer} request={asks({ details: { operationType: 'payment', moves: [{ does: 'move', amount: '5 XLM', to: TO }] } })} />, SMALL);
  await settle();
  const words = wordsOf(tree);
  expect(words).toContain('https://app.example');
  expect(words.join(' ')).toContain('My Bank asks for your signature.');
  expect(words.join('').replace(/\s/g, '')).toContain(TO);
  expect(byId(tree, 'asked-not-read')).toBeUndefined();
  act(() => tree.unmount());
});

it.each([undefined, { operationType: 'unknown' }, { operationType: 'contract', contractAddress: 'C' }, { operationType: 'payment', undecodable: true }] as const)('never calls harmless what it could not read (%#)', async (details) => {
  const tree = draw(<DappApprovalModal networkName="Stellar" onDecision={jest.fn()} request={asks({ details: details as never })} />);
  await settle();
  expect(byId(tree, 'asked-not-read')).toBeDefined();
  act(() => tree.unmount());
});

it('takes a yes only once a request has been up for a moment', async () => {
  const answer = jest.fn();
  const first = asks({ details: { operationType: 'payment', amount: '1 XLM' } });
  const tree = draw(<DappApprovalModal networkName="Stellar" onDecision={answer} request={first} />);
  await settle();
  now += 2_000;
  press(tree, 'dapp-approval-approve');
  tree.again(<DappApprovalModal networkName="Stellar" onDecision={answer} request={asks({ details: { operationType: 'payment', amount: '9000 XLM' } })} />);
  now += 200;
  press(tree, 'dapp-approval-approve');
  expect(answer.mock.calls).toEqual([[true]]);
  now += 2_000;
  press(tree, 'dapp-approval-reject');
  expect(answer.mock.calls).toEqual([[true], [false]]);
  act(() => tree.unmount());
});

it('asks for the address in other words than for a signature', async () => {
  const tree = draw(<DappApprovalModal networkName="Stellar" onDecision={jest.fn()} request={asks({ scope: 'address_disclosure' })} />);
  await settle();
  expect(wordsOf(tree)).toContain('Show it your address?');
  expect(wordsOf(tree).join(' ')).toContain('It cannot move anything.');
  act(() => tree.unmount());
});

it('says the same of a connected app, and tells it a yes or a no', async () => {
  const none = draw(<WalletConnectApprovalModal />);
  expect(wordsOf(none)).toEqual([]);
  act(() => none.unmount());

  mockPending = [{ id: 1, topic: 't', method: 'stellar_signXDR', params: {} }, { id: 2, topic: 't', method: 'stellar_signXDR', params: {} }];
  const tree = draw(<WalletConnectApprovalModal />);
  await settle();
  expect(wordsOf(tree)).toContain('https://shop.example');
  expect(wordsOf(tree).join(' ')).toContain('1 more request waits after this one.');
  // The call, the one inside it, and the money.
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['deposit', 'And one more call that you approve with it', 'transfer', '2.5 XLM']));
  expect(byId(tree, 'asked-unexplained')).toBeDefined();
  now += 2_000;
  press(tree, 'walletconnect-approve');
  await settle();
  expect(mockApprove).toHaveBeenCalledWith(mockPending[0], 'what-was-read');
  press(tree, 'walletconnect-reject');
  await settle();
  expect(mockReject).toHaveBeenCalledWith(mockPending[0]);
  act(() => tree.unmount());
});

it('reads a connected app’s request before it offers a yes, and says why Veil does not sign one', async () => {
  let refuse = (_: Error) => {};
  mockRead.mockReturnValue(new Promise((_, no) => (refuse = no)));
  mockPending = [{ id: 3, topic: 't', method: 'stellar_signXDR', params: {} }];
  const tree = draw(<WalletConnectApprovalModal />);
  await settle();
  now += 2_000;
  press(tree, 'walletconnect-approve');
  await settle();
  expect(mockApprove).not.toHaveBeenCalled();
  await act(async () => refuse(new Error('This call would change your wallet itself.')));
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Veil does not sign this', 'This call would change your wallet itself.']));
  expect(byId(tree, 'walletconnect-approve')).toBeUndefined();
  press(tree, 'walletconnect-reject');
  await settle();
  expect(mockReject).toHaveBeenCalledWith(mockPending[0]);
  act(() => tree.unmount());
});

it('says of a question that nothing is signed', async () => {
  mockRead.mockResolvedValue({ is: 'question' });
  mockPending = [{ id: 4, topic: 't', method: 'stellar_getAddress', params: {} }];
  const tree = draw(<WalletConnectApprovalModal />);
  await settle();
  expect(wordsOf(tree)).toContain('Show it your address?');
  expect(wordsOf(tree).join(' ')).toContain('It cannot move anything.');
  now += 2_000;
  press(tree, 'walletconnect-approve');
  await settle();
  expect(mockApprove).toHaveBeenCalledWith(mockPending[0], undefined);
  act(() => tree.unmount());
});
