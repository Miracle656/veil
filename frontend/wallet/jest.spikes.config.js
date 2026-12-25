/**
 * Jest for the manual spikes in spikes/: live testnet runs, never part of CI.
 *
 *   npx jest -c jest.spikes.config.js spikes/<name>.manual.ts
 *
 * The same as jest.config.js, except that it also compiles the post-quantum
 * code (@noble/*), which ships only as ES modules.
 */
const base = require('./jest.config.js')

module.exports = {
  ...base,
  testMatch: ['<rootDir>/spikes/**/*.manual.ts'],
  transform: {
    ...base.transform,
    '^.+\\.js$': ['ts-jest', { tsconfig: { allowJs: true, esModuleInterop: true } }],
  },
  transformIgnorePatterns: ['/node_modules/(?!@noble/)'],
}
