# cargo audit: triage record

This file is the written justification for every advisory that the
`Security Audit — cargo audit` job in `.github/workflows/ci.yml` ignores. It
also triages the informational warnings that the job reports but does not fail on.

The rule: **an advisory id must never go into the `ignore:` list without an
entry here.** An ignore with no reasoning is how a real advisory gets waved
through later. When you touch the list, re-run the commands below and update
the entry.

Last full pass: Dec 2026 (#1267). `cargo-audit` 0.23.0, `contracts/Cargo.lock`,
toolchain 1.85.0.

```bash
cd contracts
cargo audit                                     # full report
cargo audit --ignore RUSTSEC-2026-0009 \
            --ignore RUSTSEC-2026-0387 \
            --ignore RUSTSEC-2026-0620 \
            --ignore RUSTSEC-2026-0650 \
            --ignore RUSTSEC-2026-0659          # what CI runs, must exit 0
cargo tree -i <crate>                           # who pulls it in (host + wasm)
cargo tree -i <crate> -e normal --target wasm32-unknown-unknown   # deployed contract only
```

The `--target wasm32-unknown-unknown -e normal` tree is the one that matters most.
It is what actually ships on-chain. A crate that is absent from it cannot be
reached from a deployed contract.

---

## Ignored vulnerabilities

### RUSTSEC-2026-0387: `crypto-bigint` 0.5.5, timing variability in "constant-time" ops

- **Advisory:** https://rustsec.org/advisories/RUSTSEC-2026-0387 (fix: https://github.com/RustCrypto/crypto-bigint/pull/1365). Patched `>= 0.7.6`; 0.7.6 to 0.7.8 were yanked, so the target is 0.7.9 or later.
- **Path (full tree):**
  ```
  crypto-bigint 0.5.5
  └── elliptic-curve 0.13.8
      ├── ecdsa 0.16.9 ── p256 0.13.2 / k256 0.13.4 ── soroban-env-host 22.1.3 ── soroban-sdk 22.0.11
      ├── p256 0.13.2 ── factory (direct dependency)
      ├── primeorder 0.13.6 ── p256
      └── soroban-env-host 22.1.3
  ```
- **Path (wasm32, deployed):** only `factory` → `p256` 0.13 → `elliptic-curve` 0.13 → `crypto-bigint` 0.5.5.
- **Can we upgrade?** No. `crypto-bigint` 0.7 is only used by `elliptic-curve` 0.14 (`p256`/`k256` 0.14). `elliptic-curve` 0.13.8 requires `crypto-bigint ^0.5`. `soroban-env-host` requires `elliptic-curve ^0.13.5`, `p256 ^0.13.2` and `k256 ^0.13`. That holds in 22.1.3, which we use, and in the latest release, 30.0.1. A Soroban SDK upgrade therefore does not fix this. It needs the Soroban env to move to the RustCrypto 0.14 curve stack. Track it upstream at https://github.com/stellar/rs-soroban-env (the `p256`/`k256`/`elliptic-curve` pins in its `Cargo.toml`). Moving `factory` alone to `p256` 0.14 would not clear the advisory, because the SDK still pulls 0.5.5.
- **Why it is low impact for us** (checked, not assumed):
  1. A timing side channel needs secret-dependent arithmetic. Our contracts hold no private keys. `factory` uses `p256` only in `validate_public_key` (`factory/src/validation.rs`), which runs `VerifyingKey::from_sec1_bytes` on a **public** key supplied at wallet creation. Everywhere else, `SigningKey` appears only under `#[cfg(test)]`/dev-dependencies (`factory/src/lib.rs` tests, `invisible_wallet` tests and fixtures).
  2. Signature verification of WebAuthn P-256 signatures happens in the host (`soroban-env-host`'s `secp256r1` verify) over public inputs: a public key, a message and a signature.
  3. Contract WASM runs deterministically inside validators, metered by instruction count, not wall-clock time. An attacker cannot time a single operation on a validator the way they could time a local signing process.
  4. Signing (the secret-key operation) happens client-side in the passkey/WebAuthn authenticator. It never runs in this Rust tree.
- **Revisit when:** `soroban-sdk`/`soroban-env-host` ship with `elliptic-curve` 0.14, or when any contract starts handling a secret scalar on-chain. If that happens, drop the ignore and upgrade.

### RUSTSEC-2026-0620: `curve25519-dalek` 4.1.3, AVX-512 backend scalar-mult bug

- **Advisory:** https://rustsec.org/advisories/RUSTSEC-2026-0620. Patched `>= 5.1.0` (semver-major).
- **Path:** `curve25519-dalek` 4.1.3 ← `ed25519-dalek` 2.2.0 ← `soroban-env-host` 22.1.3. It is **not** in the wasm32 tree.
- **Why it does not apply:** on 4.x the faulty AVX-512 backend is selected only when the crate is compiled with **nightly** and the CPU has `avx512ifma` + `avx512vl`. Our builds and tests use the pinned stable 1.85 toolchain (`rust-toolchain.toml`), which uses the serial/AVX2 backends. Even where the bug applies, the worst case for `ed25519-dalek` is a valid signature being rejected, not a forged one being accepted.
- **Can we upgrade?** Not without a `soroban-env-host` release on `curve25519-dalek` 5.x.

### RUSTSEC-2026-0650 / RUSTSEC-2026-0659: `serde_json` 1.0.108

- **Advisories:** https://rustsec.org/advisories/RUSTSEC-2026-0650 (stack overflow parsing untrusted `Value`) and https://rustsec.org/advisories/RUSTSEC-2026-0659 (non-UTF-8 error message for a `bool` map key). Patched `>= 1.0.157` / `>= 1.0.156`.
- **Path:** `serde_json` ← `soroban-env-macros` (proc-macro) and the `soroban-ledger-snapshot` / `soroban-env-host` test and host tooling. It is **not** in the wasm32 tree.
- **Why it does not apply:** the proc-macro runs at compile time and parses the env interface JSON vendored inside the `soroban-env-macros` crate itself. That input is trusted and not attacker-controlled. Snapshot JSON is only read by our own tests.
- **Why not bump it anyway:** `cargo update -p serde_json --precise 1.0.157` also moves `serde`/`serde_derive` from 1.0.192 to 1.0.230 and adds `syn` 3. `serde` **is** in the wasm32 tree (via `stellar-xdr`), so the bump could change the deployed bytecode pinned in `contracts/expected-hashes.json` and the reproducible build. Do it as a deliberate change that regenerates the hashes, not as a drive-by in an audit fix.

### RUSTSEC-2026-0009: `time` 0.3.44, RFC 2822 parse stack exhaustion (re-checked)

- **Advisory:** https://rustsec.org/advisories/RUSTSEC-2026-0009. Patched `>= 0.3.47`.
- **Path:** `time` ← `serde_with` ← `stellar-xdr` / `soroban-ledger-snapshot`. `cargo tree -i time -e normal --target wasm32-unknown-unknown` is still empty, so it is host/dev-only.
- **Still justified:** the deployed contract cannot reach the parser, and the patched `time` pulls a `time-macros` that needs Rust 1.88, which breaks the pinned 1.85 reproducible build. The existing reasoning in `ci.yml` still holds.

---

## Informational warnings (not failing the build)

| Crate | Advisory | Kind | Path | Decision |
|---|---|---|---|---|
| `rand` 0.8.5 | RUSTSEC-2026-0097 | unsound | `soroban-sdk` / `soroban-env-host` / `ark-std` (host only, not in wasm32) | **Fixed:** bumped to 0.8.6 (patched `>= 0.8.6`) in `Cargo.lock`. Patch release, same MSRV, not in the wasm tree, so no bytecode change. The unsound path needed a custom `log` logger calling `thread_rng()`, which we never had. |
| `derivative` 2.2.0 | RUSTSEC-2024-0388 | unmaintained | `ark-ff` / `ark-ec` / `ark-poly` 0.4 ← `soroban-env-host` (BLS12-381 host functions) | Accept. Derive-macro only, no known vulnerability, no upgrade possible until Soroban moves to arkworks 0.5. |
| `paste` 1.0.15 | RUSTSEC-2024-0436 | unmaintained | `ark-ff` 0.4, `wasmi_core` ← `soroban-env-host` | Accept. Macro-only crate, no known vulnerability, upstream-owned. |
| `chrono` 0.4.44 | RUSTSEC-2026-0543 | unmaintained | in `Cargo.lock` only as an optional dependency of `serde_with`; not compiled (`cargo tree -i chrono -e all` is empty) | Accept. Not built at all, no known vulnerability. New since the issue was filed; listed so it is not a surprise. |
| `pin-project-lite` 0.2.17, `spin` 0.9.8 | — | yanked | host tooling | Accept for now. Yanked, but no advisory. Pick them up in the next routine `cargo update`. |

None of the warnings fail `rustsec/audit-check`. They are recorded here so the
report stays readable and the next person knows they were looked at.
