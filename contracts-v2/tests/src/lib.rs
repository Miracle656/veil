#![cfg(test)]
//! End-to-end tests of the v2 wallet: OpenZeppelin's smart account with a
//! passkey signer and an ML-DSA-65 signer that must both sign.

mod allowance;
mod allowlist;
mod harness;
mod hybrid;
mod interop;
mod private;
mod upgrade;
mod verifier;
