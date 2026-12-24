# ADR 0008: Allowances (spending limits) on the v2 wallet

Status: accepted, on testnet. Nothing here is on mainnet.
Date: 2026-12-09

## Decision

A v2 wallet can give one limited key an allowance: up to a set amount of one
token per rolling period, with no passkey prompt. It is a second context rule
on the wallet:

| Part | Value |
|---|---|
| Scope | `CallContract(<token>)`: one rule, one token |
| Signer | One key, for example Ed25519 through the Ed25519 verifier |
| Policy | OpenZeppelin `policies::spending_limit` (stellar-accounts 0.8.0) |
| Passes | `transfer` on that token, while the rolling total stays within the limit |
| Refused | Everything else: other tokens, `approve`, calls on the wallet itself |

The wallet's own rule (rule 0: passkey and ML-DSA-65, both required) is not
changed and has no limit. Only those two keys can grant, change or remove an
allowance, because every rule-management function requires the wallet's own
authorization and an allowance rule is scoped to a token, never to the wallet.

## What it is for

- The assistant paying small amounts without a prompt each time.
- Subscriptions and other repeat payments.
- A second device with a small daily budget.

## What it does not do

1. **It does not protect against theft of the owner's keys.** Whoever holds
   the passkey and the quantum key signs under rule 0, where no limit applies.
   A limit on rule 0 itself would also limit the owner, and the owner could
   lift it with the same keys, so it would add nothing.
2. **An Ed25519 allowance key is not quantum-safe.** A future quantum attacker
   who recovers that key can spend up to the limit per period, no more. For an
   allowance that must hold against that, use an ML-DSA-65 signer instead
   (`quantumSigner`); the rule accepts any external signer.
3. **The limit is per token.** Two allowances on two tokens are two budgets.
   There is no single limit across tokens or in a currency value.
4. **Only `transfer` counts.** A swap or any other contract call is refused,
   not measured.

## Rules that must hold

1. Never attach an allowance key to rule 0 or to a `Default` rule. The SDK's
   `signAllowanceAuthEntry` refuses rule 0; the policy itself refuses to
   install on anything but a `CallContract` rule.
2. One signer per allowance rule. The policy accepts any single authenticated
   signer of the rule, so a second signer is a second holder of the same budget.
3. Give an allowance an end (`valid_until`) unless there is a reason not to.
4. The policy keeps at most a fixed number of transfers in its window. When it
   is full, further transfers are refused until old ones leave the window. That
   fails closed; the app must say so instead of retrying.

## Audit status

- The spending-limit logic is the library's, and `policies/spending_limit.rs`
  is listed in the scope of OpenZeppelin's v0.8.0 audit.
- The contract in `contracts-v2/spending-limit-policy` is OpenZeppelin's
  example wrapper, unchanged apart from a header. Wrappers and examples are
  not in the audit's scope.
- Veil's use of it (rule shape, SDK encoding) is tested here and not audited.

## Built

- `contracts-v2/spending-limit-policy`, deployed on testnet (see
  `contracts-v2/deployments.json`).
- Contract tests: `contracts-v2/tests/src/allowance.rs` (limit, rolling window,
  one token, transfers only, cannot touch the wallet, owner unlimited, revoke,
  expiry, both owner keys needed to grant, SDK interop).
- SDK: `allowanceGrantArgs`, `signAllowanceAuthEntry` in `sdk/src/v2/allowance.ts`.
- `npm run v2:e2e` with `VEIL_V2_SPENDING_LIMIT` set runs grant, spend,
  over-limit refusal, self-grant refusal, and revoke on testnet.

## Not built

- App screens for granting, listing and removing allowances.
- Storage of an allowance key on the phone or with the assistant.
- Changing a limit in place (`set_spending_limit` exists on the policy; the
  SDK has no helper yet). Remove and grant again works today.
