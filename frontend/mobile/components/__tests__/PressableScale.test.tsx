import { Animated, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import * as Haptics from 'expo-haptics';

import { useReduceMotion } from '../../hooks/useReduceMotion';
import { PressableScale, type PressableScaleProps } from '../ui/PressableScale';

jest.mock('expo-haptics', () => ({
  selectionAsync: jest.fn(async () => undefined),
}));
jest.mock('../../hooks/useReduceMotion', () => ({ useReduceMotion: jest.fn(() => false) }));

type Json = { props?: Record<string, unknown>; children?: Json[] | string } | null;

type Instance = { props: Record<string, unknown> };

type Tree = {
  toJSON: () => Json | Json[] | null;
  root: { findAll: (predicate: (node: Instance) => boolean) => Instance[] };
  update: (el: unknown) => void;
  unmount: () => void;
};

type Renderer = {
  act: (fn: () => Promise<void> | void) => Promise<void> | void;
  create: (el: unknown) => Tree;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

const mockReduceMotion = useReduceMotion as jest.MockedFunction<typeof useReduceMotion>;
const mockSelection = Haptics.selectionAsync as jest.MockedFunction<typeof Haptics.selectionAsync>;

const element = (props: Partial<PressableScaleProps> = {}) => (
  <PressableScale onPress={() => undefined} {...props}>
    <Text>Tap me</Text>
  </PressableScale>
);

function render(props: Partial<PressableScaleProps> = {}): Tree {
  let tree!: Tree;
  renderer.act(() => {
    tree = renderer.create(element(props));
  });
  return tree;
}

/** The element that takes the touch, which is also the one laid out. */
function pressable(tree: Tree): Instance {
  return tree.root.findAll((node) => typeof node.props.onPressIn === 'function')[0];
}

async function press(tree: Tree, handler: 'onPressIn' | 'onPressOut'): Promise<void> {
  await renderer.act(async () => {
    (pressable(tree).props[handler] as (event?: unknown) => void)();
  });
}

describe('PressableScale', () => {
  let timing: jest.SpyInstance;

  beforeEach(() => {
    mockReduceMotion.mockReturnValue(false);
    mockSelection.mockClear();
    timing = jest.spyOn(Animated, 'timing').mockImplementation(() => ({
      start: (done?: Animated.EndCallback) => done?.({ finished: true }),
      stop: () => undefined,
      reset: () => undefined,
    }));
  });

  afterEach(() => {
    timing.mockRestore();
  });

  const targets = () => timing.mock.calls.map(([, config]) => config.toValue);

  it('renders its children', () => {
    const tree = render();
    expect(JSON.stringify(tree.toJSON())).toContain('Tap me');
  });

  it("puts the caller's style on the pressable itself, after the animated one", () => {
    const tree = render({ style: { flex: 1, width: '25%', opacity: 0.4 } });
    const style = StyleSheet.flatten(pressable(tree).props.style as StyleProp<ViewStyle>);
    expect(style).toMatchObject({ flex: 1, width: '25%', opacity: 0.4 });
  });

  it('animates scale and opacity on the native driver, in and out', async () => {
    const tree = render();

    await press(tree, 'onPressIn');
    expect(targets()).toEqual([0.98, 0.85]);

    await press(tree, 'onPressOut');
    expect(targets()).toEqual([0.98, 0.85, 1, 1]);
    for (const [, config] of timing.mock.calls) expect(config.useNativeDriver).toBe(true);
  });

  it('animates only the opacity when reduce motion is on', async () => {
    mockReduceMotion.mockReturnValue(true);
    const tree = render();
    await press(tree, 'onPressIn');
    expect(targets()).toEqual([0.85]);
  });

  it('gives a haptic only when asked to', async () => {
    await press(render(), 'onPressIn');
    expect(mockSelection).not.toHaveBeenCalled();

    await press(render({ haptic: true }), 'onPressIn');
    expect(mockSelection).toHaveBeenCalledTimes(1);
  });

  it('swallows a haptic that fails', async () => {
    mockSelection.mockRejectedValueOnce(new Error('no haptics here'));
    const tree = render({ haptic: true });
    await press(tree, 'onPressIn');
    expect(mockSelection).toHaveBeenCalledTimes(1);
    expect(targets()).toEqual([0.98, 0.85]);
  });

  it('stays still and silent when disabled', async () => {
    const tree = render({ haptic: true, disabled: true });
    await press(tree, 'onPressIn');
    expect(timing).not.toHaveBeenCalled();
    expect(mockSelection).not.toHaveBeenCalled();
  });

  it('returns to full size when it turns disabled while held', async () => {
    const tree = render();
    await press(tree, 'onPressIn');
    renderer.act(() => {
      tree.update(element({ disabled: true }));
    });
    await press(tree, 'onPressOut');
    expect(targets()).toEqual([0.98, 0.85, 1, 1]);
  });
});
