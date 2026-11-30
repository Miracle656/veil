import React from 'react';
import { AccessibilityInfo, Appearance } from 'react-native';

import { SPLASH_FAILSAFE_MS, SPLASH_TIMING, SPLASH_TOTAL_MS } from '../../lib/brandSplash';
import { BrandSplash } from '../BrandSplash';

// react-test-renderer ships no types; this is the part of it used here, as
// the other component tests in this folder declare it.
interface ReactTestRenderer {
  toJSON(): unknown;
  unmount(): void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => ReactTestRenderer;
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 24, left: 0, right: 0 }),
}));

function texts(tree: ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') walk((node as { children?: unknown }).children);
  };
  walk(tree.toJSON());
  return out;
}

async function mount(onDone = jest.fn()) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<BrandSplash onDone={onDone} />);
  });
  return { tree, onDone };
}

jest.mock('../../lib/festive', () => {
  const actual = jest.requireActual('../../lib/festive');
  return { ...actual, isFestiveSeason: jest.fn(() => false) };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const festive = require('../../lib/festive') as { isFestiveSeason: jest.Mock };

function hasSnow(tree: ReactTestRenderer): boolean {
  return JSON.stringify(tree.toJSON()).includes('brand-splash-snow');
}

describe('BrandSplash', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('dark');
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
    festive.isFestiveSeason.mockReturnValue(false);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('has no snow outside the festive season', async () => {
    festive.isFestiveSeason.mockReturnValue(false);
    const { tree } = await mount();
    expect(hasSnow(tree)).toBe(false);
  });

  it('wears the snowy mark in the festive season, and the plain one outside it', async () => {
    festive.isFestiveSeason.mockReturnValue(true);
    const inSeason = await mount();
    expect(JSON.stringify(inSeason.tree.toJSON())).toContain('brand-splash-mark-festive');
    await act(async () => {
      inSeason.tree.unmount();
    });
    festive.isFestiveSeason.mockReturnValue(false);
    const outOfSeason = await mount();
    expect(JSON.stringify(outOfSeason.tree.toJSON())).not.toContain('brand-splash-mark-festive');
  });

  it('keeps the snowy mark for someone who asked for reduced motion: a picture is not motion', async () => {
    festive.isFestiveSeason.mockReturnValue(true);
    (AccessibilityInfo.isReduceMotionEnabled as jest.Mock).mockResolvedValue(true);
    const { tree } = await mount();
    expect(JSON.stringify(tree.toJSON())).toContain('brand-splash-mark-festive');
    expect(hasSnow(tree)).toBe(false);
  });

  it('snows in the festive season', async () => {
    festive.isFestiveSeason.mockReturnValue(true);
    const { tree } = await mount();
    expect(hasSnow(tree)).toBe(true);
    // The words are all still there.
    expect(texts(tree)).toEqual(['Veil', 'from', 'Divinity Labs']);
  });

  it('does not snow when the phone asks for reduced motion, even in season', async () => {
    festive.isFestiveSeason.mockReturnValue(true);
    (AccessibilityInfo.isReduceMotionEnabled as jest.Mock).mockResolvedValue(true);
    const { tree } = await mount();
    expect(hasSnow(tree)).toBe(false);
  });

  it('still comes down on time when it is snowing', async () => {
    festive.isFestiveSeason.mockReturnValue(true);
    const { tree, onDone } = await mount();
    await act(async () => {
      jest.advanceTimersByTime(SPLASH_FAILSAFE_MS + 50);
    });
    expect(tree.toJSON()).toBeNull();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('shows the name and who it is from', async () => {
    const { tree } = await mount();
    expect(texts(tree)).toEqual(['Veil', 'from', 'Divinity Labs']);
  });

  it('removes itself and reports it, once', async () => {
    const { tree, onDone } = await mount();
    expect(tree.toJSON()).not.toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(SPLASH_FAILSAFE_MS + 50);
    });
    expect(tree.toJSON()).toBeNull();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  // Timed on the reduced-motion path, which runs on a plain timer. The test
  // environment does not play animations at their real speed.
  it('is still up just before its time is over', async () => {
    (AccessibilityInfo.isReduceMotionEnabled as jest.Mock).mockResolvedValue(true);
    const { tree } = await mount();
    await act(async () => {
      jest.advanceTimersByTime(SPLASH_TIMING.textIn + SPLASH_TIMING.hold - 50);
    });
    expect(tree.toJSON()).not.toBeNull();
  });

  it('with reduced motion, holds and then cuts away with no fade', async () => {
    (AccessibilityInfo.isReduceMotionEnabled as jest.Mock).mockResolvedValue(true);
    const { tree, onDone } = await mount();
    await act(async () => {
      jest.advanceTimersByTime(SPLASH_TIMING.textIn + SPLASH_TIMING.hold + 10);
    });
    expect(tree.toJSON()).toBeNull();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('still comes down if the reduced-motion check fails', async () => {
    (AccessibilityInfo.isReduceMotionEnabled as jest.Mock).mockRejectedValue(new Error('unavailable'));
    const { tree } = await mount();
    await act(async () => {
      jest.advanceTimersByTime(SPLASH_FAILSAFE_MS + 50);
    });
    expect(tree.toJSON()).toBeNull();
  });

  it('does not call back after it has been unmounted early', async () => {
    const { tree, onDone } = await mount();
    await act(async () => {
      tree.unmount();
    });
    await act(async () => {
      jest.advanceTimersByTime(SPLASH_TOTAL_MS + SPLASH_FAILSAFE_MS);
    });
    expect(onDone).not.toHaveBeenCalled();
  });
});
