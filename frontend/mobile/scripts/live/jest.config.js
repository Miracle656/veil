/** The app's own Jest settings, for the live script alone. `npm test` never runs it. */
const app = require('../../jest.config.js');

const CODE = '\\.[jt]sx?$';
const [, options] = app.transform[CODE];

module.exports = {
  ...app,
  rootDir: '../..',
  testMatch: ['<rootDir>/scripts/live/*.live.ts'],
  testTimeout: 240_000,
  transform: { ...app.transform, [CODE]: ['<rootDir>/scripts/live/transform.js', options] },
};
