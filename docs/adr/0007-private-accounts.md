# ADR 0007 — Private accounts: several wallets under one passkey that cannot be linked

| Field     | Value |
|-----------|-------|
| Status    | Accepted for v2. Contracts and SDK built and run on testnet 2026-12-08; shared relayer (fee payer) built on testnet 2026-12-16, docs/V2_FEE_RELAY.md; app and backend work not started |
| Date      | 2026-12-08 |
| Relates   | `docs/CONTRACTS_V2.md`, `contracts-v2/README.md`, ADR 0005 (superseded for v2 by this record) |

## Context

The v2 factory takes a salt, so one pair of keys can own many wallets. That
gives separate balances and no privacy: every wallet stores the same passkey
public key and the same ML-DSA key hash, every spend publishes the full ML-DSA
public key, and `predict_address` lets anyone compute the siblings. Stored
signer bytes are permanent public history, so this cannot be repaired after an
account exists. It has to be right at creation.

Research behind this record: `reports/Private multi account wallet design.md`
in the project handoff folder.

## Decision

**Two tiers under one passkey.**

1. **Main account.** The v2 hybrid wallet as built: the hardware-held passkey
   (P-256, WebAuthn verifier) and a PRF-derived ML-DSA-65 key, both required.
   It is the user's public identity: the Veil name and the cash rails attach to
   it and to nothing else. It is linked to the user's v1 history; accepted.

2. **Private accounts.** The same account contract from the same factory, with
   a signer pair that exists nowhere else:

   ```
   passkey PRF, salt "veil/prf/private-account/v1/<index>"
     -> HKDF-SHA256, info "veil/private-account/v1/ed25519"   -> Ed25519 key   (OpenZeppelin Ed25519 verifier)
     -> HKDF-SHA256, info "veil/private-account/v1/ml-dsa-65" -> ML-DSA-65 key (Veil ML-DSA verifier)
   ```

   Both keys are required on every transaction. The PRF salt carries the
   index, so signing for one account never brings another account's keys into
   memory, and it still costs one passkey prompt per transaction.

3. **A hardware-protected variant** for larger sums: a separate passkey per
   account, used through the ordinary hybrid path. Same contracts.

4. **Later:** a zero-knowledge verifier that hides the passkey key, added as a
   required signer next to ML-DSA on new accounts, once an audited
   zero-knowledge-mode verifier exists on Stellar.

### The trade-off, stated plainly

A default private account's classical key is a software key that the passkey
unlocks. It is not held by the phone's secure hardware, and both of the
account's keys come from one secret that is briefly in app memory. Against
malware on the device the two signers are therefore not independent; the pair
is a classical + post-quantum hybrid, not two factors. The main account keeps
the hardware-held signer. This is why item 3 exists.

## Rules that follow (each is a one-way door)

1. **One set of signer keys is one account, ever.** Always factory salt 0. The
   SDK never deploys a sibling from the same keys.
2. **The derivation above is frozen.** Strings, layout and index range are
   pinned by test vectors in `sdk/src/__tests__/v2-private.test.ts` and by the
   interop fixture. A new scheme gets a new version tag beside this one.
3. **A private account has no G account.** Deployment and every call are
   submitted by a shared relayer. The submitter is public; a per-user fee payer
   would link every account it serves.
4. **No public breadcrumbs.** v2 writes nothing about a user's keys onto any
   account. The list of a user's accounts is an encrypted blob
   (AES-256-GCM, padded) whose key comes from its own PRF salt
   (`veil/prf/account-directory/v1`) and can never sign. If the blob is lost,
   the list is rebuilt by scanning indexes until one was never deployed.
5. **Nothing user-specific in deployment arguments.** Signer data is the key
   only; no shared recovery or guardian address; the same (empty) policy set
   for everyone.
6. **Signers stay swappable and "all signers required" stays intact**, so item
   4 or hardware keys can be added to new accounts later. An upgrade can add
   privacy technology; it cannot make an already-linked account private.
7. **The app never moves money directly between a user's own accounts**, never
   sends a private address to the assistant, crash reporting or the payment
   provider, and never queries two of a user's accounts in one request.
8. **Shielded-pool keys must not derive from the fee payer** before any
   mainnet pool registration (registered pool keys cannot be changed).
9. **Off-chain:** the payment provider's customer reference becomes random,
   not derived from an address, and no record or request holds a wallet
   address and a fee-payer address together.

## What is built (branch `feat/contracts-v2`)

| Piece | Where | State |
|---|---|---|
| Ed25519 verifier (OpenZeppelin v0.8.0 example, unchanged) | `contracts-v2/ed25519-verifier` | Built, tested, on testnet |
| Private-account tests against the real Wasm | `contracts-v2/tests/src/private.rs` | 5 tests |
| Key derivation, signing, encrypted directory, discovery | `sdk/src/v2/privateAccount.ts` | 11 tests, frozen vectors |
| SDK-to-contract agreement for private accounts | `interop.json`, section `private` | Checked by the contract tests |
| Live run through a relayer account | `sdk/scripts/v2-testnet-e2e.ts` | Passed on testnet 2026-12-08 |

Testnet, 2026-12-08: a payment from a private account cost 0.0616 XLM
(6.2M instructions, 7,056-byte transaction); from the main account 0.0644 XLM
(9.1M instructions, 7,376 bytes). Deploying either cost about 0.031 XLM.

## Not built yet

- The shared relayer on mainnet. On testnet it is built (docs/V2_FEE_RELAY.md):
  Veil's fee payer submits a wallet's calls, pays their fees and the rent
  they owe, and refuses calls outside the v2 wallet's own. Its limits are per
  server instance.
- App screens: add a private account, switch accounts, link warnings.
- Real-device PRF tests on iPhone and Android, including two PRF outputs in
  one prompt. Platform support was read from secondary sources only.
- Rules 7 to 9, which are app and backend changes.
- Private funding. Today a private account can only be funded by an incoming
  payment or an on-ramp; anything sent from the user's main account links the
  two. The shielded pool is the eventual answer and is testnet-only.
- Legal review before private accounts are offered to users.

## What an observer still learns

That an account is a Veil private account (it uses the Ed25519 verifier); the
relayer operator sees every transaction it submits and the network address it
came from; the RPC provider sees which addresses one device asks about; amounts
and counterparties are public. Private accounts separate a person's accounts
from each other. They do not hide a payment.
