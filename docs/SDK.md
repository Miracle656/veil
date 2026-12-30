# Veil SDK (invisible-wallet-sdk)

The TypeScript SDK for Veil v1 wallets: register a passkey, deploy a wallet, sign
Soroban authorizations and pay, from React, Vue, Svelte, Solid, Angular, React Native
or plain JavaScript. It moved here from the README, which now leads with the
project itself. The package lives in [`sdk/`](../sdk), with its own
[README](../sdk/README.md).
## Build the SDK

```bash
cd sdk
npm install
npm run build
```

## SDK bundle size budget

The SDK's public entry points are protected by a [`size-limit`](https://github.com/ai/size-limit) budget so accidental dependency bloat is caught before it ships to integrators. CI runs `npm run size` on every push and pull request and fails the build if any entry point exceeds its limit.

```bash
cd sdk
npm run size
```

Current budgets (brotli-compressed, includes all transitive deps):

| Entry point       | Limit  |
| ----------------- | ------ |
| `dist/index.js`   | 240 KB |
| `dist/vanilla.js` | 225 KB |

If you legitimately need more headroom, raise the relevant `limit` in the `size-limit` block of `sdk/package.json` in the same PR that introduces the growth, and call out the increase in the PR description so reviewers can sanity-check the cause.

## React Native / Expo

The SDK ships a platform-split WebAuthn layer.  Metro automatically resolves
`webauthn.native.ts` over `webauthn.ts` when bundling for iOS/Android.

**Platform requirements:** iOS 16+, Android 13+ (physical device required).

### Install peer dependencies

```bash
npm install react-native-passkeys @react-native-async-storage/async-storage
# iOS only — re-run pod install after adding the native module:
npx pod-install
```

### Usage

```tsx
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useInvisibleWallet } from 'invisible-wallet-sdk';

const wallet = useInvisibleWallet({
  factoryAddress:    'CABC...',
  rpcUrl:            'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  rpId:   'your-domain.com',     // required for React Native (no window.location)
  origin: 'https://your-domain.com',
  storage: AsyncStorage,         // replaces localStorage
});
```

`rpId` and `origin` must match your app's associated domain
(`apple-app-site-association` on iOS / `assetlinks.json` on Android).

### Expo example

```bash
cd examples/expo
cp .env.example .env.local   # fill in factory address + RP details
npm install
npx expo run:ios              # physical device
```

See [`examples/expo/README.md`](../examples/expo/README.md) for full setup instructions.

### Metro resolution

The `react-native` field in `sdk/package.json` points to the TypeScript source
so Metro can apply its `.native.ts` extension resolution:

```json
"react-native": "src/index.ts"
```

No extra Babel plugins are needed when using Expo (which handles TypeScript
via `babel-preset-expo`) or standard `@react-native/metro-config`.

## Usage

### With React

```tsx
import { useInvisibleWallet } from 'invisible-wallet-sdk';

function App() {
  const wallet = useInvisibleWallet({
    factoryAddress: FACTORY_CONTRACT_ID,
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: Networks.TESTNET,
  });

  // Register a passkey and deploy a wallet contract
  await wallet.register('alice');
  const { walletAddress } = await wallet.deploy();

  // Sign a Soroban authorization entry
  const sig = await wallet.signAuthEntry(signaturePayload); // Uint8Array (32 bytes)
  // sig = { publicKey, authData, clientDataJSON, signature }
  // Encode sig as Vec<Val> and attach to the Soroban auth entry

  // Multi-signer management
  await wallet.addSigner(newPublicKey);
  await wallet.removeSigner(signerIndex);

  // Guardian recovery
  await wallet.setGuardian(guardianPublicKey);
  await wallet.initiateRecovery(newPublicKey);
  await wallet.completeRecovery(); // after 3-day timelock
}
```

### With Vue 3

```vue
<script setup lang="ts">
import { useInvisibleWallet } from 'invisible-wallet-sdk/vue';

// Same actions as the React hook — both wrap the same framework-agnostic core.
// State comes back as refs instead of React state.
const { address, isPending, error, register, deploy, login, sendPayment } =
  useInvisibleWallet({
    factoryAddress: FACTORY_CONTRACT_ID,
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: Networks.TESTNET,
  });
</script>

<template>
  <p v-if="address">Wallet: {{ address }}</p>
  <button v-else :disabled="isPending" @click="register('alice')">Create wallet</button>
</template>
```

`vue` is an optional peer dependency, so React apps never install it — and the
Vue entry point pulls in no React. See [`examples/vue/`](../examples/vue/) for a
Vite starter covering register, login and send, and [`examples/nuxt/`](../examples/nuxt/)
for the SSR flavour.

### With Svelte

```ts
import { createWalletStore } from 'invisible-wallet-sdk/svelte';

const wallet = createWalletStore({
  factoryAddress: FACTORY_CONTRACT_ID,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
});

// $wallet reactively reflects { address, isDeployed, isPending, error }
await wallet.register('alice');
await wallet.deploy(feePayerSigner); // a TransactionSigner, see sdk/README.md
const sig = await wallet.signAuthEntry(signaturePayload);
await wallet.sendPayment(feePayerSigner, to, amountInStroops);
```

The store binds the same `InvisibleWalletCore` the React hook and the Vue
composable do, so all three adapters expose an identical set of actions.

See [`sdk/src/svelte`](../sdk/src/svelte) for the adapter and
[`examples/sveltekit`](../examples/sveltekit) for a full register/dashboard/send
example.

### With Solid

```tsx
import { useInvisibleWallet } from 'invisible-wallet-sdk/solid';

function App() {
  const wallet = useInvisibleWallet({
    factoryAddress: FACTORY_CONTRACT_ID,
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: 'Test SDF Network ; September 2015',
  });

  return (
    <Show when={wallet.address()} fallback={
      <button disabled={wallet.isPending()} onClick={() => wallet.register('alice')}>
        Create wallet
      </button>
    }>
      <p>Wallet: {wallet.address()}</p>
    </Show>
  );
}
```

State arrives as Solid accessors — `wallet.address()`, `wallet.isDeployed()`,
`wallet.isPending()`, `wallet.error()` — over the same `InvisibleWalletCore`
the React, Vue and Svelte adapters bind, so the actions are identical across
all four. Called inside a component it hydrates on mount and detaches on
cleanup, which keeps it safe through a solid-start server render.

See [`sdk/src/solid`](../sdk/src/solid) for the adapter and
[`examples/solid`](../examples/solid) for a Vite starter covering register,
dashboard and send.

### With Angular

Configure the wallet once at bootstrap with `provideVeil` — standalone-component
compatible:

```ts
import { bootstrapApplication } from '@angular/platform-browser';
import { provideVeil } from 'invisible-wallet-sdk/angular';

bootstrapApplication(AppComponent, {
  providers: [
    provideVeil({
      factoryAddress: FACTORY_CONTRACT_ID,
      rpcUrl: 'https://soroban-testnet.stellar.org',
      networkPassphrase: Networks.TESTNET,
    }),
  ],
});
```

Components and services then inject the DI singleton:

```ts
import { Component, inject } from '@angular/core';
import { VeilService } from 'invisible-wallet-sdk/angular';

@Component({
  standalone: true,
  template: `
    @if (wallet.address(); as address) {
      <p>Wallet: {{ address }}</p>
    } @else {
      <button (click)="wallet.register('alice')">Create wallet</button>
    }
  `,
})
export class WalletComponent {
  readonly wallet = inject(VeilService);
}
```

State arrives as signals — `wallet.address()`, `wallet.isPending()`, etc. — over
the same `InvisibleWalletCore` every other adapter binds, so the actions are
identical across all five. Standalone apps use `provideVeil`; NgModule-based
apps import `VeilModule.forRoot(config)`.

See [`sdk/src/angular`](../sdk/src/angular) for the adapter and
[`examples/angular`](../examples/angular) for a standalone starter covering
register, login and send.

### Without a framework

```js
import { createInvisibleWallet } from 'invisible-wallet-sdk/vanilla';

// Initialize wallet
const wallet = createInvisibleWallet({
  factoryAddress: FACTORY_CONTRACT_ID,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
});

// Register a passkey and deploy a wallet contract
const { walletAddress } = await wallet.register('alice');
await wallet.deploy(feePayerSigner); // a TransactionSigner, see sdk/README.md

// Sign a Soroban authorization entry
const sig = await wallet.signAuthEntry(signaturePayload);

// All methods return Promises - no React hooks or JSX required
```

## Signature format

The contract's `__check_auth` expects the signature field to be a `Vec<Val>` with five elements:

| Index | Type         | Description                                                                          |
| ----- | ------------ | ------------------------------------------------------------------------------------ |
| 0     | `BytesN<65>` | Uncompressed P-256 public key (`0x04 \|\| x \|\| y`)                                 |
| 1     | `Bytes`      | WebAuthn `authenticatorData`                                                         |
| 2     | `Bytes`      | WebAuthn `clientDataJSON` (must contain `base64url(signature_payload)` as challenge) |
| 3     | `BytesN<64>` | Raw P-256 ECDSA signature (`r \|\| s`)                                               |
| 4     | `u64`        | The wallet's counter, from `get_nonce()`                                             |
