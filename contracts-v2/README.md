# Veil contracts v2

The next wallet contract: OpenZeppelin's smart account, opened with two keys
that must both sign, a passkey and a post-quantum ML-DSA-65 key. It replaces
our own v1 wallet contract (`../contracts/invisible_wallet`), which cannot be
upgraded and only knows passkey keys. Background: `../docs/CONTRACTS_V2.md`.

**Status: built and tested locally. Not deployed anywhere, not wired into the
apps.**

## What is here

| Crate | What it is | Source | Audited |
|---|---|---|---|
| `account` | The wallet | OpenZeppelin `stellar-accounts` 0.8.0, wrapper copied from their `multisig-smart-account` example. One change: the rule name. | Library: yes. The ~90-line wrapper: no (examples are outside the audit's scope). |
| `factory` | Deploys wallets at predictable addresses | OpenZeppelin example, unchanged | No (example) |
| `webauthn-verifier` | Checks passkey signatures | OpenZeppelin library, example wrapper unchanged | Library: yes. Wrapper: no. |
| `mldsa-verifier` | Checks ML-DSA-65 signatures with the Protocol 30 host function (CAP-87) | **Veil's own code**, about 60 lines of logic | **No** |
| `tests` | 24 tests that run the built Wasm in a Protocol 30 host | Veil | n/a |

"Audited" means OpenZeppelin's own audits of their library, most recently
`Stellar Contracts Library v0.8.0 Audit.pdf` in their repository. The
crates.io source of `stellar-accounts` and `stellar-contract-utils` 0.8.0 was
compared with the `v0.8.0` tag and is identical. Say "built on OpenZeppelin's
audited smart-account library". Do not say "audited wallet": the wrappers and
the ML-DSA verifier have not been audited by anyone.

## How the two keys work

A wallet has one rule (id 0) with two signers and no policy. OpenZeppelin's
account requires every signer of a rule that has no policy, so both must sign
every payment, every signer change and every upgrade:

- `External(webauthn_verifier, 65-byte P-256 public key)`: the passkey.
- `External(mldsa_verifier, SHA-256 of the ML-DSA-65 public key)`: the
  post-quantum key. A signer holds at most 256 bytes and the public key is
  1,952, so the wallet stores its hash and the key travels with each
  signature. The verifier checks the key against the hash, then the signature.

Both sign the same 32 bytes: the account's auth digest, which binds the
network, the wallet address, the call and the rule. The ML-DSA signature is
made under the context string `veil-smart-account/ml-dsa-65/v1`.

If a quantum computer breaks the passkey's P-256 key, the ML-DSA key still
stands. If ML-DSA or the young libraries around it turn out to be flawed, the
passkey still stands.

## Upgrades

`upgrade(new_wasm_hash, operator)` requires the wallet's own authorization, so
it takes both of that wallet's keys. The `operator` argument is ignored. No
Veil key can change any wallet. The factory has no admin and the verifiers
have no owner, no storage and no upgrade function.

## What v2 changes for users

- **New address.** A v2 wallet is a new contract, so funds move from the v1
  wallet with ordinary passkey-signed transfers (`sdk/src/v2/migration.ts`).
- **One wallet on web, Android and iPhone.** OpenZeppelin's verifier does not
  store an origin, so the v1 limit (a wallet made on Android cannot sign from
  the web or an iPhone) goes away. The passkey is still scoped to
  `app.useveilapp.xyz` by the platform.
- **Deployed at creation.** The address depends on both keys, so a wallet is
  deployed when it is made, not on first spend.
- **No guardian recovery with a timelock.** It is not in the library. A second
  device is a second rule with its own two keys.

## What v2 does not fix

- **The spending account.** Every transaction envelope is still signed by an
  Ed25519 account, and Stellar cannot protect those until Stage 2 of its
  quantum plan (target Q1 2027). Keep that account at its minimum.
- **Passkey managers without PRF.** The post-quantum key is derived from the
  passkey's PRF output. Managers that return none need a key stored on the
  device instead. Not built.
- **Speed on phones.** ML-DSA-65 signing in JavaScript under Hermes has not
  been measured.

## Measured

A hybrid token transfer in the test host: about 8.3 M instructions (the limit
per transaction is 400 M). Wasm sizes: account 47.5 KB, webauthn verifier
12.3 KB, factory 7.1 KB, ML-DSA verifier 2.2 KB.

## Build and test

Needs Rust (stable, `wasm32v1-none` target) and Stellar CLI 30.0.1 or later.

```
stellar contract build
cargo test -p veil-v2-tests
```

The client side lives in `sdk/src/v2`. `npm run v2:fixture` in `sdk/` writes
`tests/fixtures/interop.json` (a wallet address and a full two-key credential
made by the SDK with a real ML-DSA library); the `interop` tests here check
that the factory deploys to that address and the account accepts that
credential.

## Deploy

`scripts/deploy.sh testnet <identity>`. Mainnet needs `CONFIRM_MAINNET=yes`.
A deployment is permanent. See the checklist in `../docs/CONTRACTS_V2.md`.

## Before mainnet

- [ ] Testnet deployment and an end-to-end run with a real passkey: create,
      receive, send, swap, cash out, upgrade.
- [ ] Independent review of `mldsa-verifier` and the three wrappers.
- [ ] Reproducible build in CI; record the four hashes in
      `../contracts/expected-hashes.json`.
- [ ] App integration: create v2 wallet, one-prompt hybrid signing, the
      "move my funds" screen, fallback for no-PRF passkey managers.
- [ ] Measure ML-DSA-65 signing time on a mid-range Android phone.
- [ ] Decide recovery: second device rule, or a reviewed timelock policy.
- [ ] Re-check against CAP-0090 (Protocol 31 changes `__check_auth`) and
      Stellar's Stage 2 proposal when it is published.
