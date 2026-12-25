/** Addresses that DeFi had before it was a deck on Home: links, notes and the assistant still know them. */
import { act, draw } from '../components/kit/testing';

import DefiFeature from '../app/defi/[feature]';
import Defi from '../app/defi/index';
import { getWalletMode, setWalletMode } from '../lib/walletMode';

let mockParams: Record<string, string> = {};
const mockDismissTo = jest.fn();
const mockRedirect = jest.fn();
jest.mock('expo-router', () => {
  const router = { dismissTo: (to: unknown) => mockDismissTo(to) };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => mockParams,
    Redirect: ({ href }: { href: string }) => {
      mockRedirect(href);
      return null;
    },
  };
});
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../components/home/tools', () => ({ isTool: (id: string) => id === 'yield' }));

beforeEach(() => jest.clearAllMocks());

it('a tool that is there opens on Home, as its card', () => {
  mockParams = { feature: 'yield' };
  const tree = draw(<DefiFeature />);
  expect(mockDismissTo).toHaveBeenCalledWith({ pathname: '/dashboard', params: { tool: 'yield' } });
  act(() => tree.unmount());
});

it('any other name gets the deck, not a page that does nothing', () => {
  mockParams = { feature: 'stocks' };
  const tree = draw(<DefiFeature />);
  expect(mockRedirect).toHaveBeenCalledWith('/defi');
  act(() => tree.unmount());
});

it('the DeFi page is Home in DeFi', async () => {
  await setWalletMode('basic');
  const tree = draw(<Defi />);
  await act(async () => undefined);
  expect(getWalletMode()).toBe('defi');
  expect(mockDismissTo).toHaveBeenCalledWith('/dashboard');
  act(() => tree.unmount());
});
