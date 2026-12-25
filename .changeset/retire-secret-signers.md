---
'invisible-wallet-sdk': major
---

Retire the secret-bearing signer overloads (#1312). Every signing method now takes a `TransactionSigner` only.

- `SignerInput` is now just `TransactionSigner`. Passing a secret string or a `Keypair` to `deploy`, `sendPayment`, `approve`, `addSigner`, `registerAdditionalSigner`, `removeSigner`, `rotateSigner`, `setGuardian`, `initiateRecovery`, `completeRecovery` and the rest throws `Expected a TransactionSigner ...` before anything is built or submitted (a `TypeError`, which some wallet methods such as `deploy` rethrow as a plain `Error` with the same message).
- `WalletConfig.sponsorSecret` is removed. Use `sponsorSigner`. A leftover `sponsorSecret` is ignored, not rejected, so transactions go out unsponsored.
- The escrow helpers lose `senderKeypair` and `claimantKeypair`. `sender` (`createEscrow`, `reclaimEscrow`) and `claimant` (`claimEscrow`) are now required `TransactionSigner`s.
- New `createKeypairSigner(keypair)` wraps a `Keypair` you already hold (on a server, in tests, in a script) as a `TransactionSigner`.

See `docs/MIGRATION_V1_SIGNERS.md` for before/after examples.
