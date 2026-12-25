/** Android's three buttons: dark on a light colour, and who says so when several parts could. */
import { act, draw } from '../testing';

import { LAYER, useLowest, type GroundName } from '..';

const mockButtons = jest.fn();
jest.mock('../../../lib/nativeCover', () => ({ colourBarButtons: (dark: boolean) => mockButtons(dark) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));

const Part = ({ on, layer }: { on: GroundName | null; layer: number }) => {
  useLowest(on, layer);
  return null;
};
const last = () => mockButtons.mock.calls.at(-1)?.[0];

it('follows the colour that lies highest, and goes back when it is gone', () => {
  const app = (screen: GroundName | null, card: GroundName | null) => (
    <>
      <Part on={card} layer={LAYER.card} />
      <Part on={screen} layer={LAYER.screen} />
      <Part on="page" layer={LAYER.app} />
    </>
  );
  const tree = draw(app('ink', null)) as unknown as { update: (e: unknown) => void; unmount: () => void };
  expect(last()).toBe(false);
  act(() => tree.update(app('ink', 'teal')));
  expect(last()).toBe(true);
  const told = mockButtons.mock.calls.length;
  act(() => tree.update(app('sand', 'teal')));
  expect(mockButtons).toHaveBeenCalledTimes(told);
  act(() => tree.update(app(null, null)));
  expect(last()).toBe(false);
  act(() => tree.unmount());
});
