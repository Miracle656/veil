# ADR 0006 — Stealth Payments to Veil Wallets: Delayed Sweep and Linkage

| Field     | Value                      |
|-----------|----------------------------|
| Status    | Proposed                   |
| Date      | 2026-12-05                 |
| Deciders  | Veil core team             |
| Issue     | #1323                      |

**Scope today: receive only, XLM only, testnet only, behind two flags.** Veil can show a stealth meta-address and sweep a payment made to it, but no Veil screen can pay a meta-address yet, and issued assets are refused (see [Assets](#assets)).

---

## Context

Stealth addressing and a Veil wallet live in different cryptographic domains.

1. **Stealth addressing is ed25519 scalar arithmetic.** Veil uses the scheme in `frontend/wallet/lib/privacy/stealth.ts` (#1370: CryptoNote-style ed25519 with an ERC-5564 view tag, scheme `0x0101`, following a reference implementation at a pinned commit, **unaudited**). The sender derives a one-time public key
   $$P = S + (H(r \cdot V) \bmod L) \cdot B$$
   and the recipient's spending key for it is
   $$p = s + (H(v \cdot R) \bmod L) \pmod L$$
   The first byte of $H$ is the view tag the announcement feed filters by. The result is a classic Stellar account, a 56-character G-address. The testnet run below paid `GAQBOFFRM6ECMZYSSE5MTIT5FYSMHDOV7BIMPADKRTY7I6DEHWEVAF3F`.

2. **A Veil wallet is a Soroban contract.** It lives at a C-address (the testnet run's wallet is `CB526RKUVEY5ZURACPZ6CUTA7MZETLM3THW4SUB5AZGVBWLPC7Y3URWK`), its address is a function of the factory and the passkey's P-256 public key, and it is authorised through `__check_auth`. There is no ed25519 scalar to add to.

So **a stealth payment cannot land in a Veil wallet directly.** It lands at a one-time G-address, and something has to move it in. That move is public and points straight at the wallet.

---

## Options

### 1. Sweep immediately — rejected
The sweep lands in the same or the next ledger as the payment, so the link is visible both through the transfer and through timing.

### 2. Hold at the one-time address and spend from there — rejected
The wallet would track a growing set of one-time ed25519 keys, outside the passkey, outside the contract's signer rotation, limits and guardians. Each one-time account also locks at least 1 XLM of base reserve, and spending an arbitrary amount means combining many accounts.

### 3. Sweep after a random delay — chosen, with its limits stated
The payment is queued and swept into the user's own wallet after a delay drawn uniformly from 15 to 45 minutes (≈180 to ≈540 ledgers) with `crypto.getRandomValues`. The user can skip the delay ("Sweep now"); the card says that this re-creates the timing link.

This is **only a delay**. It does not split or vary the amount, and it does not hide the transfer from the one-time address to the wallet. See [What an observer learns](#what-an-observer-learns).

---

## How it works

Code: `frontend/wallet/lib/privacy/stealth.ts` (cryptography, from #1370; this change does not modify it), `frontend/wallet/lib/privacy/stealthSweep.ts` (queue and sweep), `frontend/wallet/components/StealthSweepCard.tsx` (UI).

**Keys.** The spend and view scalars `s`, `v` are derived from the same signature as the SPP privacy keys (`signPrivacyKeyDerivation` in `keys.ts`), with the 64-byte signature as the seed (`keyMaterialFromSeed`) and the module's spending and viewing labels (`deriveStealthKeys`), which keep them apart from the pool seeds. That signature is made by the spending-account (fee-payer) key. The key is derived from the passkey through PRF, but while the wallet is unlocked its seed is held in the tab's `sessionStorage` (`feePayer.ts`). Anything that can read that storage can derive `s` and `v` and spend any payment not yet swept: the same exposure the spending account already has. The scalars themselves are recomputed when needed and never stored. A wallet whose spending key is not PRF-derived (legacy) gets no stealth keys.

**Receiving.** The card shows the meta-address `st:stellar:0x<S><V>`. A sender derives `P` and gives the recipient the ephemeral key `R`; Veil has no sending side, so today that is the sender's own tool (or `createStealthPayment` in code). Scanning the announcement feed by view tag is not wired up yet, so `R` is entered by hand. The user pastes `R` into "Add a received stealth payment". The wallet recomputes `P`, checks on Horizon that XLM is held there, and queues the sweep.

**Sweeping.** The card's executor checks every 15 seconds. When the delay has passed it sweeps without being asked, **but only while the card is on screen and the wallet is unlocked**: there is no background job. So the real sweep time is "delay elapsed and the user next has Veil open", which also says when the user is online. The sweep recomputes `p` (`deriveStealthPrivateKey`) and checks that `p·B` is the queued address. It then builds a SAC `transfer` from the one-time account into the user's wallet, with the one-time account as the transaction source. `p` has no ed25519 seed behind it, so `Keypair.fromSecret` cannot hold it. The transaction is signed with the scalar directly (`signWithRawScalar`), producing a standard RFC 8032 signature, and `Transaction.addSignature` checks that signature against `P` before anything is sent.

**Destination.** The destination must be `invisible_wallet_address`, the wallet on this device. This is checked when the payment is queued and again when it is swept.

**Amounts.** The sweep moves the balance minus the account's minimum balance (base reserve × (2 + subentries + sponsoring − sponsored)), minus selling liabilities, minus the transaction's maximum fee, so it cannot fail for lack of either. The card shows the amount actually moved once the sweep is confirmed.

**Confirmation.** A sweep is `completed` only after `getTransaction` reports `SUCCESS`, and `completed` is final.
- The hash is recorded before sending. If the tab closes, the next run resolves that hash first.
- `PENDING` and `DUPLICATE` are polled.
- `TRY_AGAIN_LATER` and `ERROR` were never accepted, so that transaction is forgotten.
- A transaction that has not appeared by its 60-second expiry, plus a margin, can no longer apply, and a new one may be built.
- **Every hash ever submitted is kept**, and before any failure is recorded they are all looked up again. A lagging RPC can report an expired transaction as unseen when it actually landed; the retry then finds the balance gone. Without this check that would be shown as "too small to cover the reserve" for a payment that was swept.
- **One sweep per payment at a time, across tabs**, through the Web Locks API (`veil-stealth-sweep:<id>`), with an in-memory guard as the fallback. And no later write, from any tab, can change a record once it is `completed`.
- Failed sweeps stay on the card with the reason and a Retry button. Completed ones stay with their transaction hash and swept amount until dismissed.

**Gating.** The card, the executor and every entry point require `isStealthSweepEnabled()`: both `isPrivacyEnabled()` and `isStealthEnabled()` (`NEXT_PUBLIC_STEALTH_FEATURE_FLAG`). Each is off unless its build flag is set, and both are always off on mainnet. `stealth.ts` also refuses every key operation on its own while the stealth flag is off.

---

## Assets

**XLM only.** A sender can create a one-time account with XLM, but cannot pay it an issued asset such as USDC: the account needs a trustline first, the trustline must be signed with `p`, and the account must exist and hold XLM for its reserve before that. Nothing in this change creates the trustline, so an issued asset would arrive nowhere. Issued assets are therefore refused when queued, with that reason, instead of being accepted and never sweepable. Supporting them needs a three-step flow (sender creates the account, recipient adds the trustline, sender pays), left for later.

---

## Storage and backup

The queue (`veil_stealth_pending_sweeps`, namespaced per network) holds **public data only**: the one-time address, the ephemeral key `R`, the destination, the amount and the submitted hashes. No one-time key is ever written anywhere.

`R` is not on chain: it exists in this browser's storage and with the sender. **If site data is cleared before the sweep (Safari clears it after 7 days without a visit), the payment can only be recovered by getting `R` from the sender again.** The card says this at import and shows `R` on each unswept row so the user can keep a copy.

**Decision: the queue stays out of the backup for now.** `R` is public, so including it would be safe. But the backup format (`WalletBackupMetadata` in `sdk/src/backup.ts`) has no field for it, and adding one changes the SDK's backup format for web and mobile, which belongs in its own change. The exclusion is explicit in `collectWalletMetadata` (`frontend/wallet/lib/backup.ts`) and tested. Adding `R` to the backup is the recommended follow-up if this leaves preview.

---

## What an observer learns

```
Sender ──(payment)──► one-time G-address ──(15–45 min later, while Veil is open)──► user's Veil wallet (C-address)
```

**Hidden**
- **Until the sweep**, nobody, the sender included, can tell from the chain which wallet the one-time address belongs to.
- The meta-address does not contain the wallet address, so publishing it does not reveal the wallet or its balance.

**Not hidden**
- **The sender learns the wallet as soon as the sweep lands.** The sender knows the one-time address, and the sweep is a public transfer from it straight to the wallet. Anyone else who looks at the one-time address sees the same.
- The amount is not split or varied: the wallet receives the payment minus the reserve left behind and the fee.
- The only decorrelation is timing, and it is weak: 15 to 45 minutes after import, then whenever the user next has Veil open and unlocked. "Sweep now" removes it entirely.

To break the on-chain link, the funds have to go through the SPP shielded pool instead of straight into the wallet.

The card shows this under "What observers see" (`getStealthLinkageDisclosure`).

---

## Cost

Each stealth payment leaves **at least 1 XLM behind** at its one-time address: the account's base reserve (2 × 0.5 XLM), which the sweep cannot move without merging the account. Merging (`accountMerge`) would recover it, but only into a G-address, and Veil wallets are C-addresses. So a payment smaller than about 1 XLM plus the fee cannot be swept at all, and every payment costs the recipient 1 XLM plus the sweep fee. In the testnet run, a 20 XLM payment delivered 18.9747254 XLM: 1 XLM reserve and 0.0252746 XLM fee.

---

## Testnet run

`frontend/wallet/lib/privacy/__tests__/stealthSweep.live.test.ts` runs the real modules against testnet (skipped unless `STEALTH_LIVE=1`): it deploys a fresh wallet from the testnet factory, derives the meta keys through `signPrivacyKeyDerivation` and `stealth.ts`, has a sender pay a one-time address, imports the payment, sweeps it, and checks the wallet's on-chain XLM balance went up by exactly the swept amount. Hashes are in the pull request description.

---

## Reference identifiers

All identifiers are full 56-character values.

- Mainnet native asset contract: `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA`
- Testnet native asset contract: `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Mainnet passkey factory: `CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK`
- Testnet passkey factory: `CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA`

The sweep code does not use these constants. It derives the native asset's contract id from the active network passphrase (`Asset.contractId`).
