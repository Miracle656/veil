/**
 * The Basic | DeFi switch, the home-screen panel it reveals, and the DeFi
 * feature screen.
 *
 * Pins that the switch changes and remembers the mode, that every panel tile
 * leads to its own screen, and that an unfinished screen says so and points
 * at what already does part of the job, instead of showing dead controls.
 */

import fs from 'fs';
import path from 'path';

import { Animated, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';

// The jest.mock calls below are hoisted above these imports, so the screens
// load against the mocks.
import DefiFeatureScreen from '../app/defi/[feature]';
import DefiScreen from '../app/defi/index';
import { DefiPanel } from '../components/DefiPanel';
import {
  FloatingModeSwitch,
  MODE_SWITCH_PIN_TOP,
  ModeSwitch,
  segmentAt,
  thumbAt,
} from '../components/ModeSwitch';
import { useWalletMode } from '../hooks/useWalletMode';
import { DEFI_FEATURES } from '../lib/defiFeatures';
import { getWalletMode, hydrateWalletMode, setWalletMode } from '../lib/walletMode';

const mockPush = jest.fn();
const mockDismissTo = jest.fn();
let mockParams: Record<string, string | undefined> = {};
const mockStorage = new Map<string, string>();

jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mockReact = require('react');
  return {
    useRouter: () => ({ push: mockPush, back: jest.fn(), dismissTo: mockDismissTo }),
    useLocalSearchParams: () => mockParams,
    Redirect: ({ href }: { href: unknown }) => mockReact.createElement('Redirect', { href }),
  };
});
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }), isDark: true }),
}));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('../components/FlowHeader', () => ({ FlowHeader: () => null }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockStorage.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStorage.set(key, value);
    }),
  },
}));

// No @types package ships for react-test-renderer; this is the slice used here.
type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
};
type Root = {
  findAllByProps: (p: object) => Instance[];
  findAllByType: (t: unknown) => Instance[];
};
type Tree = { root: Root; unmount: () => void };
type Renderer = {
  act: (fn: () => Promise<void> | void) => Promise<void>;
  create: (el: unknown) => Tree;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const React = require('react');

function text(node: Instance | string): string {
  return typeof node === 'string' ? node : node.children.map(text).join('');
}

/** The outermost node carrying a testID: the composite, which holds onPress. */
function byTestId(root: Root, testID: string): Instance {
  const found = root.findAllByProps({ testID })[0];
  if (!found) throw new Error(`no element with testID ${testID}`);
  return found;
}

async function render(element: unknown): Promise<Tree> {
  let tree: Tree | undefined;
  await renderer.act(async () => {
    tree = renderer.create(element);
  });
  return tree as Tree;
}

async function close(tree: Tree): Promise<void> {
  await renderer.act(async () => {
    tree.unmount();
  });
}

async function press(node: Instance): Promise<void> {
  await renderer.act(async () => {
    (node.props.onPress as () => void)();
  });
}

/** Reports a size for a node, as the native layout pass would. */
async function layOut(node: Instance, width: number, height = 30): Promise<void> {
  await renderer.act(async () => {
    (node.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y: 0, width, height } } });
  });
}

beforeEach(async () => {
  mockPush.mockClear();
  mockDismissTo.mockClear();
  mockParams = {};
  await hydrateWalletMode();
  await setWalletMode('basic');
  mockStorage.clear();
});

describe('ModeSwitch', () => {
  // The track's border and padding put the first half 4pt in, so with both
  // halves 58pt wide Basic spans x 4–62 and DeFi x 62–120.
  const HALF = 58;
  const ON_BASIC = 20;
  const ON_DEFI = 100;

  /** Renders the switch with both halves measured, as the layout pass would. */
  async function renderMeasured(): Promise<Tree> {
    const tree = await render(React.createElement(ModeSwitch));
    await layOut(byTestId(tree.root, 'mode-switch-basic'), HALF);
    await layOut(byTestId(tree.root, 'mode-switch-defi'), 51);
    return tree;
  }

  /** A finger that touches the switch at `x` and lifts without sliding. */
  async function tap(x: number): Promise<void> {
    await renderer.act(async () => {
      fireGestureHandler(getByGestureTestId('mode-switch-tap'), [
        { state: State.BEGAN, x, y: 15 },
        { state: State.ACTIVE, x, y: 15 },
        { state: State.END, x, y: 15 },
      ]);
    });
  }

  /** A finger that touches at `from`, slides to `to`, and lifts there. */
  async function drag(from: number, to: number, end: { y?: number; velocityX?: number } = {}): Promise<void> {
    const y = end.y ?? 15;
    const velocityX = end.velocityX ?? 0;
    await renderer.act(async () => {
      fireGestureHandler(getByGestureTestId('mode-switch-drag'), [
        { state: State.BEGAN, x: from, y: 15 },
        { state: State.ACTIVE, x: from + 8, y: 15 },
        { state: State.ACTIVE, x: to, y, velocityX },
        { state: State.END, x: to, y, velocityX },
      ]);
    });
  }

  const selected = (tree: Tree, testID: string) => byTestId(tree.root, testID).props.accessibilityState;

  it('starts on Basic and moves to DeFi when DeFi is tapped, remembering it', async () => {
    const tree = await renderMeasured();
    expect(selected(tree, 'mode-switch-basic')).toEqual({ selected: true });
    expect(selected(tree, 'mode-switch-defi')).toEqual({ selected: false });

    await tap(ON_DEFI);

    expect(getWalletMode()).toBe('defi');
    expect(mockStorage.get('veil_wallet_mode')).toBe('defi');
    expect(selected(tree, 'mode-switch-defi')).toEqual({ selected: true });
    expect(selected(tree, 'mode-switch-basic')).toEqual({ selected: false });

    await tap(ON_BASIC);
    expect(getWalletMode()).toBe('basic');
    await close(tree);
  });

  it('tapping the mode already on is not a change', async () => {
    const tree = await renderMeasured();
    await tap(ON_BASIC);
    expect(getWalletMode()).toBe('basic');
    expect(mockStorage.has('veil_wallet_mode')).toBe(false);
    await close(tree);
  });

  it('lands a drag on the half nearer the finger when it lifts', async () => {
    const tree = await renderMeasured();
    // Past the middle: DeFi.
    await drag(ON_BASIC, ON_DEFI);
    expect(getWalletMode()).toBe('defi');
    // Back, but not past the middle: still DeFi.
    await drag(ON_DEFI, 80);
    expect(getWalletMode()).toBe('defi');
    // All the way back: Basic.
    await drag(ON_DEFI, ON_BASIC);
    expect(getWalletMode()).toBe('basic');
    await close(tree);
  });

  it('lets a flick carry the thumb across before the middle', async () => {
    const tree = await renderMeasured();
    await drag(ON_BASIC, 45);
    expect(getWalletMode()).toBe('basic');
    await drag(ON_BASIC, 45, { velocityX: 800 });
    expect(getWalletMode()).toBe('defi');
    await close(tree);
  });

  it('changes nothing when the finger lifts well away from the switch', async () => {
    const tree = await renderMeasured();
    await drag(ON_BASIC, ON_DEFI, { y: -80 });
    expect(getWalletMode()).toBe('basic');
    expect(mockStorage.has('veil_wallet_mode')).toBe(false);
    await close(tree);
  });

  it('lets a screen reader choose either half', async () => {
    const tree = await renderMeasured();
    const activate = async (testID: string) => {
      await renderer.act(async () => {
        const node = byTestId(tree.root, testID);
        (node.props.onAccessibilityAction as (e: unknown) => void)({ nativeEvent: { actionName: 'activate' } });
      });
    };
    expect(byTestId(tree.root, 'mode-switch-defi').props.accessibilityLabel).toBe('DeFi mode');
    await activate('mode-switch-defi');
    expect(getWalletMode()).toBe('defi');
    await activate('mode-switch-basic');
    expect(getWalletMode()).toBe('basic');
    await close(tree);
  });

  it('gives both halves the wider word’s width, so the thumb only slides', async () => {
    const tree = await render(React.createElement(ModeSwitch));
    const thumbs = () => tree.root.findAllByProps({ pointerEvents: 'none' });
    // No thumb until both halves have been measured.
    expect(thumbs()).toHaveLength(0);

    await layOut(byTestId(tree.root, 'mode-switch-basic'), HALF);
    await layOut(byTestId(tree.root, 'mode-switch-defi'), 51);

    const minWidth = (testID: string) =>
      StyleSheet.flatten(byTestId(tree.root, testID).props.style as StyleProp<ViewStyle>)?.minWidth;
    expect(minWidth('mode-switch-basic')).toBe(HALF);
    expect(minWidth('mode-switch-defi')).toBe(HALF);
    expect(thumbs().length).toBeGreaterThan(0);
    await close(tree);
  });

  it('finds the half under a finger, and centres the thumb under it with a little give', () => {
    expect(segmentAt(ON_BASIC, HALF)).toBe(0);
    expect(segmentAt(61, HALF)).toBe(0);
    expect(segmentAt(62, HALF)).toBe(1);
    expect(segmentAt(ON_DEFI, HALF)).toBe(1);
    // Centred on Basic, centred on DeFi, and midway.
    expect(thumbAt(4 + HALF / 2, HALF)).toBeCloseTo(0, 5);
    expect(thumbAt(4 + HALF * 1.5, HALF)).toBeCloseTo(1, 5);
    expect(thumbAt(4 + HALF, HALF)).toBeCloseTo(0.5, 5);
    // Pulled 1 half past DeFi, it moves only a quarter of that.
    expect(thumbAt(4 + HALF * 2.5, HALF)).toBeCloseTo(1.25, 5);
    expect(thumbAt(4 - HALF / 2, HALF)).toBeCloseTo(-0.25, 5);
    // Not yet measured: the thumb stays put.
    expect(thumbAt(ON_DEFI, 0)).toBe(0);
  });
});

describe('FloatingModeSwitch', () => {
  /** How far down the screen the floating switch is drawn. */
  function offset(tree: Tree): number {
    const style = byTestId(tree.root, 'mode-switch-float').props.style as unknown[];
    const moved = style[1] as { transform: { translateY: { __getValue: () => number } }[] };
    return moved.transform[0]!.translateY.__getValue();
  }

  it('rests where the page left room, pins at the top, and follows a pull down', async () => {
    const scrollY = new Animated.Value(0);
    const tree = await render(React.createElement(FloatingModeSwitch, { scrollY, restY: 60 }));
    // Interpolation is floating point, so compare to the tenth of a point.
    expect(offset(tree)).toBeCloseTo(60, 1);

    // Off the native driver, Animated re-renders the view on each change.
    const scrollTo = (y: number) => renderer.act(async () => scrollY.setValue(y));
    await scrollTo(30);
    expect(offset(tree)).toBeCloseTo(30, 1);
    // It reaches the top once the page has scrolled the distance between.
    await scrollTo(60 - MODE_SWITCH_PIN_TOP);
    expect(offset(tree)).toBeCloseTo(MODE_SWITCH_PIN_TOP, 1);
    await scrollTo(900);
    expect(offset(tree)).toBeCloseTo(MODE_SWITCH_PIN_TOP, 1);
    // Pulling to refresh scrolls past the top, and the switch comes along.
    await scrollTo(-40);
    expect(offset(tree)).toBeCloseTo(100, 1);
    await close(tree);
  });

  it('lets taps beside the pill through to the page, and reports its height', async () => {
    const onHeight = jest.fn();
    const tree = await render(
      React.createElement(FloatingModeSwitch, { scrollY: new Animated.Value(0), restY: 60, onHeight }),
    );
    expect(byTestId(tree.root, 'mode-switch-float').props.pointerEvents).toBe('box-none');

    await layOut(byTestId(tree.root, 'mode-switch'), 124, 38);
    expect(onHeight).toHaveBeenCalledWith(38);
    await close(tree);
  });
});

describe('useWalletMode', () => {
  it('re-renders its component when the mode changes elsewhere', async () => {
    function Probe() {
      const { mode, isDefi } = useWalletMode();
      return React.createElement(Text, { testID: 'probe' }, `${mode}:${isDefi}`);
    }
    const tree = await render(React.createElement(Probe));
    expect(text(byTestId(tree.root, 'probe'))).toBe('basic:false');

    await renderer.act(async () => {
      await setWalletMode('defi');
    });
    expect(text(byTestId(tree.root, 'probe'))).toBe('defi:true');
    await close(tree);
  });
});

describe('DefiPanel', () => {
  it('shows a tile for every DeFi feature, in order, each marked as being built', async () => {
    const tree = await render(React.createElement(DefiPanel));
    for (const feature of DEFI_FEATURES) {
      const tile = byTestId(tree.root, `defi-tile-${feature.slug}`);
      expect(text(tile)).toContain(feature.name);
      expect(text(tile)).toContain('Being built');
    }
    await close(tree);
  });

  it('opens the tapped feature, and See all opens the DeFi page', async () => {
    const tree = await render(React.createElement(DefiPanel));
    await press(byTestId(tree.root, 'defi-tile-perps'));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: '/defi/[feature]',
      params: { feature: 'perps' },
    });

    const seeAll = tree.root.findAllByProps({ accessibilityLabel: 'See all DeFi screens' })[0];
    await press(seeAll);
    expect(mockPush).toHaveBeenLastCalledWith('/defi');
    await close(tree);
  });
});

describe('DeFi page', () => {
  it('lists every feature with its summary', async () => {
    const tree = await render(React.createElement(DefiScreen));
    for (const feature of DEFI_FEATURES) {
      expect(text(byTestId(tree.root, `defi-row-${feature.slug}`))).toContain(feature.summary);
    }
    await close(tree);
  });
});

describe('DeFi feature screen', () => {
  it('says an unfinished screen does nothing yet, and links to what does part of the job', async () => {
    mockParams = { feature: 'yield' };
    const tree = await render(React.createElement(DefiFeatureScreen));
    const all = tree.root.findAllByType(Text).map(text).join('\n');
    expect(all).toContain('This screen is being built and does nothing yet.');
    expect(all).toContain('Until it is ready, Earn does part of the job.');

    await press(byTestId(tree.root, 'defi-meanwhile-link'));
    expect(mockPush).toHaveBeenLastCalledWith('/earn');
    await close(tree);
  });

  it('offers no link when nothing in the app does part of the job yet', async () => {
    mockParams = { feature: 'perps' };
    const tree = await render(React.createElement(DefiFeatureScreen));
    const all = tree.root.findAllByType(Text).map(text).join('\n');
    expect(all).toContain('This screen is being built and does nothing yet.');
    expect(all).not.toContain('Until it is ready');
    expect(tree.root.findAllByProps({ testID: 'defi-meanwhile-link' })).toHaveLength(0);
    await close(tree);
  });

  it('sends an unknown feature to the DeFi page instead of an empty screen', async () => {
    mockParams = { feature: 'nope' };
    const tree = await render(React.createElement(DefiFeatureScreen));
    const redirect = tree.root.findAllByType('Redirect')[0];
    expect(redirect?.props.href).toBe('/defi');
    await close(tree);
  });
});

describe('DEFI_FEATURES', () => {
  it('keeps the web wallet’s list and order', () => {
    expect(DEFI_FEATURES.map((f) => f.slug)).toEqual(['perps', 'stocks', 'yield', 'cross-chain']);
  });

  it('has unique, URL-safe slugs', () => {
    const slugs = DEFI_FEATURES.map((f) => f.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9-]+$/);
  });

  it('only points "meanwhile" at screens this app has', () => {
    const app = path.join(__dirname, '..', 'app');
    for (const feature of DEFI_FEATURES) {
      if (!feature.meanwhile) continue;
      const route = feature.meanwhile.href.replace(/^\//, '');
      const candidates = [`${route}.tsx`, `(tabs)/${route}.tsx`, `${route}/index.tsx`];
      expect(candidates.some((c) => fs.existsSync(path.join(app, c)))).toBe(true);
    }
  });
});
