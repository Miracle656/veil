# Reproducing an Empty, Undeployed Wallet for Passkey Key Recovery Tie-Break

## Purpose
This document describes how to reproduce an empty, undeployed wallet state to exercise the second-signature tie-break in passkey public-key recovery (`lib/recoverPasskeyKey.ts`) on a real device authenticator.

## Prerequisites
- A physical device (iOS, Android, or desktop with a hardware/platform WebAuthn authenticator).
- Access to the Veil wallet app pointed at Stellar testnet (or a local/staging environment where no funding or deployment has occurred).

## Steps to Reproduce an Empty, Undeployed Wallet
1. **Create a fresh passkey**: Register a new passkey in the wallet app without funding the derived Stellar address (do not use a faucet or transfer XLM/USDC to it).
2. **Verify undeployed & empty state**: Confirm on Horizon / Soroban RPC that the derived `C...` contract address does not exist on-chain (no deployed contract instance, zero balance).
3. **Clear local public-key state**: Clear local storage / app storage (or export/re-import only the credential ID) so the app has the credential ID but no stored P-256 public key.
4. **Trigger key recovery**: Initiate a recovery flow that requests a WebAuthn assertion. Because no candidate public key has on-chain evidence, the recovery logic requests a second assertion to intersect the candidate sets.
5. **Observe authenticator behavior**:
   - **Non-deterministic (randomized ECDSA nonce)**: The two assertions produce distinct `(r, s)` signatures, narrowing the candidate intersection to a single P-256 public key.
   - **Deterministic (RFC 6979) with identical challenge**: If the authenticator produces identical signatures for the same challenge, the candidate intersection remains the full set and recovery refuses as expected.
