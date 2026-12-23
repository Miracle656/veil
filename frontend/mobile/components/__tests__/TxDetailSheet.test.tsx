/** The detail sheet follows the hide amounts setting. */
import { TxDetailSheet, type TxRecord } from '../TxDetailSheet';

let mockHidden = false;

jest.mock('@gorhom/bottom-sheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return { BottomSheetModal: View, BottomSheetView: View, BottomSheetBackdrop: View };
});
jest.mock('../../hooks/useNetwork', () => ({ useNetwork: () => ({ network: {} }) }));
jest.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }) }),
}));
jest.mock('../../hooks/useHiddenAmounts', () => ({
  useHiddenAmounts: () => ({
    hidden: mockHidden,
    mask: (value: string) => (mockHidden ? '••••' : value),
  }),
}));
jest.mock('../../lib/about', () => ({ explorerTxUrl: () => null, openExternalUrl: jest.fn() }));

type Tree = { toJSON: () => unknown; unmount: () => void };
type Renderer = {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (el: unknown) => Tree;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

const swap: TxRecord = {
  id: 'op-1',
  type: 'swapped',
  amount: '12.5',
  asset: 'XLM',
  counterparty: 'swap',
  timestamp: 1_760_000_000,
  destAmount: '3.75',
  destAsset: 'USDC',
};

async function shown(): Promise<string> {
  let tree!: Tree;
  await renderer.act(async () => {
    tree = renderer.create(<TxDetailSheet tx={swap} />);
  });
  const text = JSON.stringify(tree.toJSON());
  tree.unmount();
  return text;
}

it('shows both amounts when amounts are visible', async () => {
  mockHidden = false;
  const text = await shown();
  expect(text).toContain('12.5 XLM');
  expect(text).toContain('3.75');
});

it('keeps the assets and hides both amounts when amounts are hidden', async () => {
  mockHidden = true;
  const text = await shown();
  expect(text).toContain('•••• XLM');
  expect(text).toContain('USDC');
  expect(text).not.toContain('12.5');
  expect(text).not.toContain('3.75');
});
