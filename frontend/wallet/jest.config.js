/** @type {import('jest').Config} */
const config = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  roots: ['<rootDir>'],
  testMatch: [
    '**/__tests__/**/*.test.ts',
    '**/__tests__/**/*.test.tsx',
    '**/tests/**/*.test.ts',
    '**/tests/**/*.test.tsx',
  ],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      tsconfig: {
        jsx: 'react',
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
      },
    }],
    // SDK 17's XDR layer depends on `uint8array-extras`, which ships ESM only.
    // Compile that dependency to CommonJS for Jest.
    '^.+\\.js$': ['babel-jest', { presets: [require.resolve('next/babel')] }],
  },
  transformIgnorePatterns: ['/node_modules/(?!.*(@exodus|@noble|@walletconnect|uint8array-extras))'],
  // SDK source (compiled from ../../sdk/src) imports @stellar/stellar-sdk and
  // friends, but its sibling sdk/node_modules isn't installed in the wallet CI
  // job. Add the wallet's node_modules to the resolver search path (the jest
  // analog of next.config's resolve.modules prepend) so those imports resolve
  // to the wallet's copy through normal package resolution — a moduleNameMapper
  // would instead force a specific build and break jsdom's browser-field logic.
  modulePaths: ['<rootDir>/node_modules'],
  // And ahead of the SDK's own, where that is installed.
  resolver: '<rootDir>/jest.resolver.js',
  // Replicate tsconfig paths so Jest resolves workspace aliases
  moduleNameMapper: {
    // The app-root alias (`@/*` -> `./*` in tsconfig). Without this, any module
    // under test that imports a sibling via `@/lib/...` fails to resolve.
    '^@/(.*)$':         '<rootDir>/$1',
    '^@veil/utils$':    '<rootDir>/../../sdk/src/utils',
    '^@veil/sdk$':      '<rootDir>/../../sdk/src/index',
    '^@veil/v2$':       '<rootDir>/../../sdk/src/v2/index',
    '^@veil/events$':   '<rootDir>/../../sdk/src/events',
    '^@veil/testnet-fees$': '<rootDir>/../../sdk/src/testnetFees',
    '^@veil/recovery$': '<rootDir>/../../sdk/src/recovery/sep30',
    '^@veil/backup$':   '<rootDir>/../../sdk/src/backup',
    '^@veil/sep7$':     '<rootDir>/../../sdk/src/sep7',
    '^@veil/prf$':      '<rootDir>/../../sdk/src/crypto/prf',
    '^@veil/agent-review$': '<rootDir>/../mobile/lib/agentMessages',
    // The agent's auth surface. The page imports only the purpose-bound
    // message bytes (agentLogin.ts — dependency-free) — not the full
    // agent-core barrel, which would pull the whole agent pipeline into the
    // client bundle. agentLogin's `.js`-style sibling imports are mapped below.
    '^@veil/agent-core$': '<rootDir>/../../packages/agent/src/handler',
    '^@veil/agent-auth$': '<rootDir>/../../packages/agent/src/auth',
    '^@veil/agent-login$': '<rootDir>/../../packages/agent/src/agentLogin',
    // The agent sources import each other with explicit `.js` extensions
    // (Node ESM style); the agent package's own jest config maps those, and
    // so does this one for anything the wallet imports from there.
    '^(\\.{1,2}/.*)\\.js$': '$1',
    // The ONE dApp allow-list — mobile's module, imported by the web wallet
    // (see dappParity.test.ts, which pins this mapping to the real file).
    '^@veil/dapps$':    '<rootDir>/../mobile/lib/dappAllowlist',
  },
  setupFiles: ['<rootDir>/jest.setup.js'],
  setupFilesAfterEnv: [],
  collectCoverageFrom: [
    'lib/**/*.ts',
    '!lib/**/*.d.ts',
    '!lib/__tests__/**',
  ],
}

module.exports = config
