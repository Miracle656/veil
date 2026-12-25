/** The old address of Earn leads to Yield, a card of Home. */
import React from 'react';
import EarnRoute from '../app/(tabs)/earn';

const mockTo = jest.fn();
jest.mock('expo-router', () => ({
  Redirect: ({ href }: { href: string }) => {
    mockTo(href);
    return null;
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: { act: (fn: () => void) => void; create: (el: unknown) => unknown } = require('react-test-renderer');

it('leads to Yield', () => {
  renderer.act(() => {
    renderer.create(React.createElement(EarnRoute));
  });
  expect(mockTo).toHaveBeenCalledWith('/dashboard?tool=yield');
});
