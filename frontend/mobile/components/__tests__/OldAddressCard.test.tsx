/** "Check an old address": which of the two addresses needs XLM when nothing could be moved. */
import { act, byId, draw, press, wordsOf } from '../kit/testing';

import { OldAddressCard } from '../OldAddressCard';

const mockBring = jest.fn();
jest.mock('../../lib/oldAddressCheck', () => ({
  checkOldAddress: async (address: string) => ({ result: 'found', address, secret: '', source: 'kept-on-phone' }),
  bringOldAddressAcross: () => mockBring(),
}));
jest.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));

it.each([
  ['destination-reserve', 'Your current spending address needs about 1 more XLM before it can receive this. Add XLM to it and try again. Nothing was moved.'],
  ['too-little-for-fee', 'That address needs about 1 more XLM to pay the network fee. Send it there and try again. Nothing was moved.'],
])('says which address needs more XLM: %s', async (reason, words) => {
  mockBring.mockResolvedValue({ swept: false, reason, shortfallXlm: 1 });
  const tree = draw(<OldAddressCard />);
  act(() => byId(tree, 'old-address-input')!.props.onChangeText('G'));
  await act(async () => press(tree, 'old-address-check'));
  await act(async () => press(tree, 'old-address-move'));
  expect(wordsOf(tree)).toContain(words);
  act(() => tree.unmount());
});
