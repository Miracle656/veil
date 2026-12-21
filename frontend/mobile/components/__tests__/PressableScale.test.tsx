import { Text } from 'react-native';

jest.mock('expo-haptics', () => ({
  selectionAsync: jest.fn().mockResolvedValue(undefined),
  ImpactFeedbackStyle: { Light: 'light' },
}));

import { PressableScale } from '../ui/PressableScale';

type Json = { props?: Record<string, unknown>; children?: Json[] | string } | null;

type Tree = {
  toJSON: () => Json | Json[] | null;
};

type Renderer = {
  act: (fn: () => void) => void;
  create: (el: unknown) => Tree;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

describe('PressableScale', () => {
  it('renders its children', () => {
    let tree!: Tree;
    renderer.act(() => {
      tree = renderer.create(
        <PressableScale onPress={() => undefined}>
          <Text>Tap me</Text>
        </PressableScale>,
      );
    });
    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('Tap me');
  });


});