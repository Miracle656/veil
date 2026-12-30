# invisible-wallet-sdk

## 1.0.0

### Major Changes

- 049aff7: Retire the secret-bearing signer overloads (#1312). Every signing method now takes a `TransactionSigner` only.

  - `SignerInput` is now just `TransactionSigner`. Passing a secret string or a `Keypair` to `deploy`, `sendPayment`, `approve`, `addSigner`, `registerAdditionalSigner`, `removeSigner`, `rotateSigner`, `setGuardian`, `initiateRecovery`, `completeRecovery` and the rest throws `Expected a TransactionSigner ...` before anything is built or submitted (a `TypeError`, which some wallet methods such as `deploy` rethrow as a plain `Error` with the same message).
  - `WalletConfig.sponsorSecret` is removed. Use `sponsorSigner`. A leftover `sponsorSecret` is ignored, not rejected, so transactions go out unsponsored.
  - The escrow helpers lose `senderKeypair` and `claimantKeypair`. `sender` (`createEscrow`, `reclaimEscrow`) and `claimant` (`claimEscrow`) are now required `TransactionSigner`s.
  - New `createKeypairSigner(keypair)` wraps a `Keypair` you already hold (on a server, in tests, in a script) as a `TransactionSigner`.

  See `docs/MIGRATION_V1_SIGNERS.md` for before/after examples.

### Minor Changes

- fd2f39a: Consolidate React Native passkeys onto `react-native-passkeys` (breaking for RN consumers).

  The SDK's native WebAuthn provider (`webauthn.native.ts`) previously required the
  `react-native-passkey` package, while apps that also needed PRF assertions and
  discoverable sign-in had to add `react-native-passkeys` — two libraries wrapping the
  same platform API, pinning different `androidx.credentials` versions. `npm install
invisible-wallet-sdk` still works unchanged (both peers were optional), but React
  Native installs must now provide `react-native-passkeys` instead of
  `react-native-passkey`:

  ```bash
  npm install react-native-passkeys
  ```

  Registration now runs through `react-native-passkeys.create()`: same challenge/RP/user
  encoding, same `extensions: { prf: {} }` PRF enrolment, same base64url SPKI, so the
  derived P-256 public key — and therefore the wallet address — is byte-for-byte
  unchanged. Assertions return `publicKeyBytes: null` explicitly (platform passkeys do
  not expose the key on assertions; this matches the documented interface and the
  previous native behaviour, which left it unset).

- 9510766: Ship a real ESM build alongside the CommonJS one, and describe both truthfully.

  Until now `main` and `module` both pointed at `dist/index.js`, which is
  CommonJS, and no `exports` entry had an `import` or `require` condition, so
  ESM and CommonJS consumers were handed the same CommonJS file (#1216). The
  0.2.0 notes said the package shipped ESM; it did not.

  - `dist/` is CommonJS (`"type": "commonjs"`, `main`, `require`).
  - `dist/esm/` is ESM (`module`, `import`), with its own declarations, so
    TypeScript under `node16`/`nodenext` gets ESM types for ESM imports.
  - `/angular` is ESM only. `@angular/core` ships only ESM, so a CommonJS build
    of the adapter could not load its own peer on Node before 20.19.
  - The `react-native` condition still resolves to TypeScript source for Metro,
    and is now first in each entry so a resolver that also asserts
    `import`/`require` cannot pick `dist/` over it.
  - `invisible-wallet-sdk/react` loads again: its build pointed at
    `dist/src/…`, which the post-build flattening had moved, so it threw
    `Cannot find module '../../src/useInvisibleWallet'` on import.

- 0a5f388: Add session keys for the wallet code deployed on mainnet (WASM SHA-256
  `b485f817469402ba4ccc24ea30077308f69589cbe0897db49087b15f58659ea5`).

  - `buildRegisterSessionKeyCall` and `buildRevokeSessionKeyCall` build the
    wallet's own `register_session_key` and `revoke_session_key` calls, in the
    deployed argument order, for the passkey ceremony to sign. The register
    builder refuses an expiry later than `maxSessionKeyExpiry`: about 180 days on
    mainnet. Past that, the network refuses the whole registration.
  - `signAuthEntryWithSessionKey` checks an auth entry against the transaction's
    own calls, then signs it with the session key and returns the three-item
    `[key_id, signature, wallet nonce]` credential.
  - `readSessionKey` reads a key's record (`pubkey`, `targetContract`,
    `selector`, `amountCap`, `spent`, `expiry`) from temporary storage, or
    returns `null` when the wallet has none.
  - `sessionKeyRetryableError` reports the wallet's `NonceMismatch`, which the
    host reports only as `Error(Auth, InvalidAction)`, as a retryable
    `SessionKeyNonceMismatch`.

  `hostFunctionCalls` and `AuthEntryRejected` are now exported as well.

- 9220138: A signed message says who signed it by the passkey's public key. `signMessage` takes the message and the signer, and `verifyMessage` takes the public key to bind to as its last argument; messages of earlier versions still verify. New passkeys are labelled with their day and a short tag, `Veil 30 Oct 2026 (a3f1)`, unless a name is given, and each has a random `user.id` of its own. The new option `otherWallets` names where the other wallets of a device are kept: `register()` tells the authenticator which passkeys open those too. `rotateSigner` tries the signed call before it submits it, as adding and removing a signer do. `assertEntryAuthorized`, `rootContractCall` and `cappedExpiration` are exported, for clients that ask for an approval of their own.
- 48194bd: `WalletConfig.signerWithoutPasskey`: an application can sign for a wallet that has no passkey on this device, such as one recovered from a phrase whose key the contract lists as a signer. `signAuthEntry`, and every method built on it (`addSigner`, `registerAdditionalSigner`, `setGuardian`, `approve` and so on), asks it first. A wallet with a passkey returns null and is prompted as before.

  `addSigner` and `registerAdditionalSigner` ask the wallet's contract which index a new signer would get, and refuse, before anything is made or signed, when a signer is there already. The v1 contract on mainnet uses the number of signers as the index, so after a removal it could write a new key over one still in use. `registerAdditionalSigner(signer, { replaces })` swaps a new passkey for another signer, such as a lost phone's, in one `rotate_signer` call.

### Patch Changes

- 3f55c8b: Fix `approve` with an expiry, which the wallet contract always rejected.

  `approve` encoded `Some(expiry)` as a one-element `Vec[u64]`. The contract's
  `expiry: Option<u64>` decodes `None` from `Void` and `Some` from the bare `u64`
  (soroban-env-common `option.rs`), so the `Vec` failed conversion and every
  `approve` that passed an expiry failed. The only allowances the SDK could grant
  were permanent ones. It now sends the bare `u64`.

  `approve` also accepts `bigint` for `amount` and `expiry`, so i128 amounts
  are no longer rounded through a JS `number`. The argument encoding is exported
  as `encodeApproveArgs`.

  Note that `approve` replaces the stored expiry as well as the amount: calling
  it without an expiry makes the allowance permanent, even if it had one before.

- 96b76a2: Fix signing on Protocol 30 networks. With `@stellar/stellar-sdk` 15.1.0, `rpc.Server.getLatestLedger()` throws "XDR Read Error: unknown StellarValueType member for value 3" on mainnet and testnet, because it decodes a ledger header newer than it understands. The SDK called it while signing an authorization entry, so every passkey-signed transaction failed. The latest ledger sequence is now read through a helper that falls back to the plain JSON-RPC reply when the header cannot be decoded.
- 18c4b62: Mark `react` and `@tanstack/react-query` as optional in `peerDependenciesMeta`
  so non-React consumers (`/vanilla`, `/vue`, `/svelte`, `/solid`, `/angular`) do
  not have React installed automatically by npm 7+.
- 01eb9a1: Name the address that was paid when it had a number in it. For a payment to a muxed address (M…, SEP-23), Horizon gives the plain account in `to` and the address in `to_muxed`. The activity feed took `to`, so the number was lost, and two payments to two addresses on one account looked the same. `counterparty` of a sent payment is now the whole address. Nothing changes for a payment to a plain account.
- 932a495: Exclude SDK test and story files from the published npm package.
- 179d7e1: Allow bundlers to discard unused SDK modules while retaining Angular runtime
  initialization. Carry the side-effect exceptions into the generated ESM package
  scope and isolate Stellar-dependent wallet address derivation so small utility
  imports do not include the wallet or its dependencies. Public exports and address
  derivation are unchanged.
- 8377e38: Add `repository`, `homepage`, `bugs` and `engines` to the published manifest, so
  the npm page links back to the source, the SDK reference and the issue tracker.
  `engines.node` is `>=20`, the version every CI job that builds or tests the SDK
  runs on. `repository` carries `directory: "sdk"`, which npm provenance needs to tie
  a published build to the commit that produced it.
- 2f9b6ac: Stop the Stellar Wallets Kit adapter (`invisible-wallet-sdk/stellar-wallets-kit`) opening a popup at an address that was never deployed. On an ordinary website, with no `url` configured, `isAvailable()` is now `false` and every call rejects with `ext: 'not_available'` and a pointer to Veil Connect, instead of failing on a blank page. Inside the Veil app's dApp browser (`window.veil`) nothing changes. A page that implements the popup protocol can still be named with `url`; only Veil's own origin or localhost is opened.
- 283a435: On testnet, contract calls set aside room for storage prices that rise while they wait, and a fee above 429.5 XLM goes out in a fee bump of the signer's own. A call the account cannot pay for says how much test XLM it needs. Mainnet is unchanged.

## 0.2.0

### Minor Changes

- 0afa16e: Initial release of `invisible-wallet-sdk`:
  - Client SDK for Invisible Wallet (Soroban + WebAuthn passkeys).
  - Verified subpath exports for default (`.`), `./vanilla`, `./react`, and `./vue`.
  - ESM modules and TypeScript type definitions for Web, React Native, and Node environments.
  - Standalone documentation and quick-start guides for React, Vue 3, and framework-agnostic usage.
