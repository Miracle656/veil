/**
 * #1079 — the names screen sends an unverified buyer to the one-time NIN check
 * before anything is signed or charged, and hands `/verify` a route it will
 * accept, so they come back to the name they typed.
 *
 * The name stays because `/verify` returns with `dismissTo`, which leaves this
 * screen mounted underneath. That half is `inAppPath`'s, tested on its own;
 * this suite pins the sending half: no registration without verification, and
 * a `returnTo` that the allowlist actually accepts.
 */

import React from 'react';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), dismissTo: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));

jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }) }),
}));

jest.mock('../components/FlowHeader', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  return { FlowHeader: (props: object) => React.createElement('FlowHeader', props) };
});

jest.mock('../components/SlideToConfirm', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  return { SlideToConfirm: (props: object) => React.createElement('SlideToConfirm', props) };
});

jest.mock('../lib/walletStore', () => ({
  getWalletAddress: jest.fn(async () => 'C_SMART_WALLET'),
}));

jest.mock('../lib/veilIans', () => ({
  namesContractId: () => 'C_NAMES_REGISTRY',
}));

const mockIsNairaVerified = jest.fn();
jest.mock('../lib/onramp', () => ({
  isNairaVerified: (...args: unknown[]) => mockIsNairaVerified(...args),
}));

const mockRegisterName = jest.fn();
jest.mock('../lib/names', () => {
  const actual = jest.requireActual('../lib/names');
  return {
    ...actual,
    nameState: jest.fn(async () => 'available'),
    quoteFromChain: jest.fn(async () => 50_000_000n),
    usdcBalance: jest.fn(async () => 1_000_000_000n),
    registerName: (...args: unknown[]) => mockRegisterName(...args),
  };
});

import NamesScreen from '../app/names';
import { inAppPath } from '../app/verify';

type Instance = { props: Record<string, any> };
type Renderer = {
  act: (fn: () => Promise<void> | void) => Promise<void>;
  create: (el: unknown) => {
    root: {
      findByProps: (p: object) => Instance;
      findByType: (t: unknown) => Instance;
    };
  };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

/** Render, type a free name, let the debounced lookup land, then slide. */
async function typeAndSlide(typed: string) {
  let tree!: ReturnType<Renderer['create']>;
  await renderer.act(async () => {
    tree = renderer.create(React.createElement(NamesScreen));
  });
  const root = tree.root;
  await renderer.act(async () => {
    root.findByProps({ accessibilityLabel: 'The name you want' }).props.onChangeText(typed);
  });
  await renderer.act(async () => {
    jest.advanceTimersByTime(400);
  });
  const slide = root.findByProps({ testID: 'names-slide-to-claim' });
  expect(slide.props.disabled).toBe(false);
  await renderer.act(async () => {
    slide.props.onConfirm();
  });
  return root;
}

describe('names screen verification gate (#1079)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    mockRegisterName.mockResolvedValue('tx_hash');
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('sends an unverified buyer to /verify and charges nothing', async () => {
    mockIsNairaVerified.mockResolvedValue(false);

    await typeAndSlide('ada');

    expect(mockRegisterName).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledTimes(1);
    const [target] = mockPush.mock.calls[0];
    expect(target.pathname).toBe('/verify');
    expect(target.params.summary).toContain('ada*useveilapp.xyz');
    // The route it asks to come back to is one `/verify` will honour;
    // otherwise the buyer lands on the dashboard and the name is gone.
    expect(inAppPath(target.params.returnTo)).toBe('/names');
  });

  it('lets a verified buyer register without a detour', async () => {
    mockIsNairaVerified.mockResolvedValue(true);

    await typeAndSlide('ada');

    expect(mockPush).not.toHaveBeenCalled();
    expect(mockRegisterName).toHaveBeenCalledTimes(1);
    expect(mockRegisterName.mock.calls[0][1]).toBe('ada');
  });
});
