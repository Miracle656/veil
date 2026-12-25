/**
 * A screen with something to type into gives way to the keyboard: `keyboard` on the
 * kit's `Screen` keeps its foot above it. `behavior="height"` left the screen short
 * after the keyboard had gone, with the button cut off, so it is used nowhere.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

it.each(['airtime', 'buy-ngn', 'cash-out', 'names', 'verify'])('%s makes room for the keyboard', (screen) => {
  const code = readFileSync(join(__dirname, '..', 'app', `${screen}.tsx`), 'utf8');
  expect(code).toMatch(/<KeyboardAvoidingView|\n\s+keyboard\n/);
  expect(code).not.toContain("'height'}");
});
