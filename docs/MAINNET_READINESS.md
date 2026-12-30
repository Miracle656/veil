# Mainnet Readiness

This note records what became of four findings of the 2026-08-05 external assessment that
concern the contracts. Security reports are handled privately: see [SECURITY.md](../SECURITY.md),
which also says what has been audited.

## Findings

| ID | Description | Status |
|----|-------------|--------|
| M1 | `authData` flags validation | In the contracts on mainnet |
| M2 | Ceremony type validation | In the contracts on mainnet |
| M3 | On-curve public-key validation in production WASM | In the source, for the next factory |
| C4 | Authentication on `factory.init` | In the contracts on mainnet |

## M3 - On-curve public-key validation

`contracts/factory/src/validation.rs` now calls
`p256::ecdsa::VerifyingKey::from_sec1_bytes` unconditionally. The production dependency uses
`default-features = false` with the `ecdsa` feature, so the check compiles for
`wasm32-unknown-unknown` without enabling `std` or pulling in the incompatible default
`getrandom` path.

This change applies only to factories deployed from the new WASM. Veil's factory and
wallet are not upgradeable. The factory already deployed on mainnet retains its previous code, so closing M3
for mainnet requires deploying this build as a new factory at a new address and updating users
to that address.

### Evidence and release artifacts

- A testnet transaction proving rejection of `0x04 || 0x01*64` with `InvalidPublicKey` has not
  yet been recorded. The acceptance criterion remains open.
- The PR review measured the factory WASM at 4,249 bytes before this change and 24,911 bytes
  after it: +20,662 bytes, approximately 5.9x. This increase requires an explicit decision
  against the constraints in [`wasm-size-optimization.md`](wasm-size-optimization.md).
- `contracts/expected-hashes.json` must be updated with the factory hash from the reproducible
  CI build. A local build hash is not canonical and must not be used for that update.

## Before the next mainnet factory

1. Deploy the new factory to testnet and record the invalid-key rejection transaction.
2. Run the pinned reproducible build and update `contracts/expected-hashes.json` from its CI log.
3. Finish the remediation of the audit, and the legal, monitoring, and operational sign-off.
