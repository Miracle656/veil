# ADR 0006 — Stealth Payments to Veil Wallets: Decorrelated Sweep and Linkage

| Field     | Value                      |
|-----------|----------------------------|
| Status    | Proposed                   |
| Date      | 2026-11-28                 |
| Deciders  | Veil core team             |
| Issue     | #1323                      |

---

## Context

Stealth addressing and a Veil wallet live in different cryptographic domains.

1. **Stealth addressing is ed25519 scalar arithmetic.** The sender derives a one-time public key
   $$P = S + \text{scalar}(H(r \cdot V)) \cdot G$$
   and the recipient's spending key for it is
   $$p = s + \text{scalar}(H(v \cdot R)) \pmod L$$
   The result is a classic Stellar account, a 56-character G-address such as `GDZX4M24GBL77E6V7TFFWJ6W6O6Q2UPL2H6XGY3BGYUDF63L45WGFK4W`.

2. **A Veil wallet is a Soroban contract.** It lives at a C-address such as `CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA`, its address is a function of the factory and the passkey's P-256 public key, and it is authorised through `__check_auth`. There is no ed25519 scalar to add to.

So **a stealth payment cannot land in a Veil wallet directly.** It lands at a one-time G-address, and something has to move it in. That move is where the privacy goes: receive at 14:02 and sweep at 14:02, and an observer has joined the two with a timestamp.

---

## Options

### 1. Sweep immediately and accept the timing link — rejected
Fast, but the sweep lands in the same or the next ledger as the payment. Any indexer links the payment to the wallet. A feature that says "private" and does this is worse than none, because users act on the promise.

### 2. Hold at the one-time address and spend from there — rejected
The wallet would track a growing set of one-time ed25519 keys, outside the passkey, outside the contract's signer rotation, limits and guardians. Each one-time account also locks at least 1 XLM of base reserve (more with trustlines), and spending an arbitrary amount means combining many accounts.

### 3. Sweep, but decorrelate with a random delay — chosen
The payment is queued and swept into the user's own wallet after a delay drawn uniformly from 15 to 45 minutes (≈180 to ≈540 ledgers), using `crypto.getRandomValues`. The user can skip the delay ("Sweep now"); the card says that this re-creates the timing link.

---

## How it works

Code: `frontend/wallet/lib/privacy/stealth.ts` (cryptography), `frontend/wallet/lib/privacy/stealthSweep.ts` (queue and sweep), `frontend/wallet/components/StealthSweepCard.tsx` (UI).

**Keys.** The spend and view scalars `s`, `v` are derived from the same passkey-bound signature as the SPP privacy keys (`keys.ts`), under the domains `veil-stealth/spend-key/v1` and `veil-stealth/view-key/v1`. They are recomputed when needed and never stored. A wallet whose spend key is not PRF-derived (legacy or random) gets no stealth keys.

**Receiving.** The card shows the meta-address `veilstealth1:<S><V>`. The sender derives `P` and publishes the ephemeral key `R`. The user pastes `R` into "Add a received stealth payment". The wallet recomputes `P`, checks on Horizon that the asset is actually held there, and queues the sweep. Any asset other than XLM must name its issuer.

**Sweeping.** When the delay has passed and the wallet is unlocked, the card's executor sweeps without being asked. It recomputes `p` from the passkey and `R`, and checks that `p·G` is the queued address. It then builds a SAC `transfer` from the one-time account into the user's wallet, with the one-time account as the transaction source. `p` has no ed25519 seed behind it, so `Keypair.fromSecret` cannot hold it. The transaction is signed with the scalar directly, as a standard ed25519 signature, and `Transaction.addSignature` checks that signature against `P` before anything is sent.

**Destination.** The destination must be `invisible_wallet_address`, the wallet on this device. This is checked when the payment is queued and again when it is swept.

**Amounts.** XLM sweeps move the balance minus the account's minimum balance (base reserve × (2 + subentries + sponsoring − sponsored)), minus selling liabilities, minus the transaction's maximum fee. That way the full-balance sweep cannot fail for lack of either. An issued asset moves its whole balance, and its fee must be covered by XLM above the reserve.

**Confirmation.** A sweep is `completed` only after `getTransaction` reports `SUCCESS`.
- The hash is recorded before sending. If the tab closes, the next run resolves that hash first.
- `PENDING` and `DUPLICATE` are polled.
- `TRY_AGAIN_LATER` and `ERROR` were never accepted, so they are marked `failed`.
- A transaction that has not appeared by its 60-second expiry, plus a margin, can no longer apply. It is marked `failed`.
- On retry, the wallet looks up the earlier hash before it builds a new transaction, so a late success is never sent twice.
- Failed sweeps stay on the card with the reason and a Retry button.

**Gating.** The card, the executor and every entry point require `isPrivacyEnabled()`. That is off unless the build flag is set, and always off on mainnet.

---

## Storage and backup

The queue (`veil_stealth_pending_sweeps`, namespaced per network) holds **public data only**: the one-time address, the ephemeral key `R`, the destination, the asset and the amount. No one-time key is ever written anywhere.

The queue is **explicitly excluded** from the backup (`collectWalletMetadata` in `frontend/wallet/lib/backup.ts`, with a test). It contains nothing secret, and nothing that cannot be rebuilt: if site data is cleared, the payment is still recoverable from the passkey plus `R`, which the sender holds. This meets the issue's requirement that a retained key be "covered by the existing backup path or explicitly excluded". No key is retained at all.

---

## What an observer learns

```
Sender ──(payment)──► one-time G-address ──(15–45 min later)──► user's Veil wallet (C-address)
```

**Hidden**
- The sender does not learn which wallet received the payment. They only saw the meta-address.
- The sweep is not adjacent to the payment in time, so timestamps alone do not join them.

**Still correlatable**
- The sweep is a public transfer from the one-time address to the wallet. That one-time address received only this payment, so following the transfer links the payment to the wallet.
- The swept amount is close to the amount paid (minus reserve and fee).
- "Sweep now" removes the delay, and with it the timing protection.

To break the on-chain link as well, the funds should go into the SPP shielded pool instead of straight into the wallet.

The card shows this text under "What observers see" (`getStealthLinkageDisclosure`).

---

## Reference identifiers

All identifiers are full 56-character values.

- Mainnet native asset contract: `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA`
- Testnet native asset contract: `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Mainnet passkey factory: `CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK`
- Testnet passkey factory: `CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA`

The sweep code does not use these constants. It derives each asset's contract id from the active network passphrase (`Asset.contractId`).
