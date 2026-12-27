/**
 * For tests: a phone to draw a screen on, and ways to look at it and press it.
 * Import it before anything of the app, because it readies the gestures for Jest.
 */
import 'react-native-gesture-handler/jestSetup';

import type { ReactElement } from 'react';
import { Dimensions } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

type Node = { type: unknown; props: Record<string, any>; parent: Node | null; children: unknown[] };
export type Tree = { root: { findAll: (f: (node: Node) => boolean, how?: { deep: boolean }) => Node[] }; update: (el: ReactElement) => void; unmount: () => void };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: { act: (f: () => unknown) => any; create: (el: ReactElement) => Tree } = require('react-test-renderer');
export const act = renderer.act;

export const PHONE = { frame: { x: 0, y: 0, width: 412, height: 915 }, insets: { top: 48, bottom: 24, left: 0, right: 0 } };
export const SMALL = { frame: { x: 0, y: 0, width: 360, height: 740 }, insets: { top: 36, bottom: 48, left: 0, right: 0 } };
/** The size of most phones. */
export const COMMON = { frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 52, bottom: 24, left: 0, right: 0 } };
/** The phone's text size, 1 as it comes. Until it is said, Jest's phone has it at the largest. */
export const textSize = (fontScale: number) => act(() => Dimensions.set({ window: { width: 360, height: 800, scale: 3, fontScale } }));

export function draw(el: ReactElement, phone = PHONE): Tree & { again: (el: ReactElement) => void } {
  let tree!: Tree;
  const on = (inside: ReactElement) => <SafeAreaProvider initialMetrics={phone}>{inside}</SafeAreaProvider>;
  act(() => {
    tree = renderer.create(on(el));
  });
  return Object.assign(tree, { again: (next: ReactElement) => act(() => tree.update(on(next))) });
}

const isHost = (node: Node) => typeof node.type === 'string';
/** Every word on the screen, in order. */
export const wordsOf = (tree: Tree): string[] =>
  tree.root
    .findAll((n) => isHost(n) && n.type === 'Text')
    .map((n) => n.children.filter((c) => typeof c === 'string').join(''))
    .filter(Boolean);
export const byId = (tree: Tree, id: string): Node | undefined => tree.root.findAll((n) => isHost(n) && n.props.testID === id)[0];
export const byLabel = (tree: Tree, label: string): Node | undefined => tree.root.findAll((n) => isHost(n) && n.props.accessibilityLabel === label)[0];

/** Presses what has this test name or label. Nothing happens when it is disabled, as on a phone. */
export function press(tree: Tree, name: string): void {
  // The innermost one is what the finger meets.
  const found = tree.root.findAll((n) => (n.props.testID === name || n.props.accessibilityLabel === name || n.props.label === name) && typeof n.props.onPress === 'function').pop();
  if (!found) throw new Error(`Nothing to press: ${name}`);
  if (found.props.disabled) return;
  act(() => found.props.onPress());
}
