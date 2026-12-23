/**
 * A tap on a notification opens /transactions with the event's id and type.
 * The screen finds that record and opens its detail sheet, once.
 */
import { Keypair } from '@stellar/stellar-sdk';

import TransactionsScreen from '../app/transactions';
import { rememberNotifiedEvent } from '../lib/notifiedEvents';

const mockAddress = Keypair.random().publicKey();
const mockPresent = jest.fn();
const mockLoadPage = jest.fn();
let mockParams: { eventId?: string; eventType?: string } = {};

jest.mock('expo-router', () => ({ useLocalSearchParams: () => mockParams }));
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return { SafeAreaView: View };
});
jest.mock('../components/FlowHeader', () => ({ FlowHeader: () => null }));
jest.mock('../components/ActivityFeed', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/NairaOrderHistory', () => ({ NairaOrderHistory: () => null }));
jest.mock('../components/TxDetailSheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  return {
    TxDetailSheet: React.forwardRef(function TxDetailSheet(
      { tx }: { tx: { id: string } | null },
      ref: unknown,
    ) {
      React.useImperativeHandle(ref, () => ({ present: () => mockPresent() }), []);
      return React.createElement('mock-sheet', { testID: 'sheet', txId: tx?.id });
    }),
  };
});
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }) }),
}));
jest.mock('../lib/activityFeed', () => ({
  hydrateActivityFeed: jest.fn(),
  movementKey: (r: { id: string }) => `movement of ${r.id}`,
}));
jest.mock('../lib/horizonActivity', () => ({
  loadHorizonActivityPage: (...args: unknown[]) => mockLoadPage(...args),
}));
jest.mock('../lib/walletStore', () => ({ getWalletAddress: async () => mockAddress }));

type Instance = { props: Record<string, unknown> };
type Tree = {
  root: {
    findByProps: (props: object) => Instance;
    findAll: (match: (node: Instance) => boolean) => Instance[];
  };
  unmount: () => void;
};
type Renderer = {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (el: unknown) => Tree;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const record = (id: string, type: 'sent' | 'received') => ({
  id,
  type,
  amount: '5',
  asset: 'XLM',
  counterparty: mockAddress,
  timestamp: 1_760_000_000,
});

async function open(params: { eventId?: string; eventType?: string }): Promise<Tree> {
  mockParams = params;
  let tree!: Tree;
  await renderer.act(async () => {
    tree = renderer.create(<TransactionsScreen />);
    await settle();
  });
  return tree;
}

async function pullToRefresh(tree: Tree): Promise<void> {
  const [scroll] = tree.root.findAll((node) => Boolean(node.props.refreshControl));
  const control = scroll.props.refreshControl as { props: { onRefresh: () => Promise<void> } };
  await renderer.act(async () => {
    await control.props.onRefresh();
  });
}

const shownId = (tree: Tree) => tree.root.findByProps({ testID: 'sheet' }).props.txId;

beforeEach(() => {
  jest.clearAllMocks();
  mockLoadPage.mockResolvedValue({
    records: [record('op-2', 'sent'), record('op-1', 'received')],
    nextCursor: null,
  });
});

it('opens the sheet of the transaction the notification was about', async () => {
  const tree = await open({ eventId: 'op-1', eventType: 'received' });

  expect(mockPresent).toHaveBeenCalledTimes(1);
  expect(shownId(tree)).toBe('op-1');
  tree.unmount();
});

it('finds the payment when it now has another id', async () => {
  rememberNotifiedEvent('w-42', 'movement of op-1');
  const tree = await open({ eventId: 'w-42', eventType: 'received' });

  expect(mockPresent).toHaveBeenCalledTimes(1);
  expect(shownId(tree)).toBe('op-1');
  tree.unmount();
});

it('shows only the list when the payment behind the id is not loaded', async () => {
  rememberNotifiedEvent('w-43', 'movement of op-9');
  const tree = await open({ eventId: 'w-43', eventType: 'received' });

  expect(mockLoadPage).toHaveBeenCalledTimes(1);
  expect(mockPresent).not.toHaveBeenCalled();
  tree.unmount();
});

it('does not open the same sheet again on a refresh', async () => {
  const tree = await open({ eventId: 'op-1', eventType: 'received' });
  await pullToRefresh(tree);

  expect(mockLoadPage).toHaveBeenCalledTimes(2);
  expect(mockPresent).toHaveBeenCalledTimes(1);
  tree.unmount();
});

it.each([
  ['was opened without an event', {}],
  ['does not have the record', { eventId: 'op-9', eventType: 'received' }],
  ['has the id under another type', { eventId: 'op-1', eventType: 'sent' }],
])('shows only the list when the screen %s', async (_case, params) => {
  const tree = await open(params);

  expect(mockLoadPage).toHaveBeenCalledTimes(1);
  expect(mockPresent).not.toHaveBeenCalled();
  tree.unmount();
});
