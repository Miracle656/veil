# Contracts v2 — the upgradeability gap, and the v2 wallet

**Status:** decided on 2026-12-08: v2 is built on OpenZeppelin's smart accounts and runs on testnet (§9) · **Found:** 2026-09-13

This records a gap found while answering "can one passkey own multiple wallets?", how it
got past us, what it means for mainnet, and the work that closes it. Keep the checklists
current: this file is what gets read back when the reminder comes round.

---

## 1. The finding

**Neither the v1 wallet nor its factory can be upgraded.** Soroban supports it — a contract can replace its own
code in place, keeping its address and storage, via
`env.deployer().update_current_contract_wasm(new_wasm_hash)` exposed through a function the
contract defines. We never wrote that function for them.

Evidence, reproducible from the repo:

| Check | Result |
|---|---|
| `grep -rn "update_current_contract_wasm\|fn upgrade" contracts/invisible_wallet contracts/factory --include=*.rs` | **no matches** |
| Factory public functions (`contracts/factory/src/lib.rs`) | `__constructor(admin)`, `init(wasm_hash)`, `deploy(public_key, rp_id, origin)` — nothing else. Still true of the **deployed** factory (built from `ccebd01a9b71c9857e6cd1e05dbdf6d45ea38ba2`). Source on `main` has since added a fourth, `set_wasm_hash`, which is not deployed; see §6. |
| `init` | sets the wallet Wasm hash **once**; a second call fails `AlreadyInitialized` |
| Wallet salt in `deploy` | `SHA-256(public_key)` only; a second deploy for the same key fails `AlreadyDeployed` |

**Our own docs said otherwise** until they were corrected (§7). `frontend/docs/pages/contract-upgrades.mdx`, live on
docs.useveilapp.xyz, documented two upgrade paths:

| Documented | Exists |
|---|---|
| Factory `set_wasm_hash` (new wallets use new code) | ❌ on mainnet, and it can never be added there. ✅ **Written in source, not deployed**: commit `d93abe5cb66391d0aa4435bb1207a13444ae86c5` (#1171) added an admin-gated `set_wasm_hash` to `contracts/factory/src/lib.rs`. It only takes effect in a factory deployed from that source, and only for wallets deployed after the call. |
| Wallet `upgrade(new_wasm_hash)` via `update_current_contract_wasm` | ❌ |

## 2. What it means

- **The mainnet factory is permanent.** `CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK`
  will deploy the wallet code it was initialised with (wallet WASM SHA-256
  `b485f817469402ba4ccc24ea30077308f69589cbe0897db49087b15f58659ea5`) for as long as the apps point at it.
  It has no `set_wasm_hash`, so that hash can never change.
- **Every wallet already on mainnet runs that code forever.** A bug fix in the wallet contract
  reaches only wallets deployed afterwards, from a new factory. Existing users would have to
  move their funds.
- **Limits per token reach new wallets only.** In the source, a spend limit is kept per
  `(key_id, token contract)`, each pair with its own cap, total and 24-hour window. A wallet
  deployed from the old factory keeps one limit for all tokens together. No app sets that
  limit (`set_key_spend_limit` is called from nowhere), so nothing depends on it.
- **One passkey = one wallet per network**, fixed by the salt. Changing that needs a new factory.
- **A new factory means new addresses for everyone.** The factory's own address is part of
  every wallet address (`HashIdPreimage::ContractId { networkId, factory, salt }`). A new
  factory can keep the *formula* — wallet 0 still salted with `SHA-256(public_key)` — but not
  the *addresses*. Wallets on the old factory stay where they are.

## 3. How it got past us

1. **The page arrived as a contributor docs PR.** Added in `5c923e7` (Wave PR #332,
   2026-06-25). Written as a procedure for functions that did not exist — the factory snippet
   is even labelled *"new function for operator-controlled upgrade"*, a proposal rendered as
   instructions.
2. **It was merged as documentation, in a batch sweep, without checking its claims against
   `contracts/`.** A page that confidently describes upgrades makes everyone assume they exist.
3. **No implementation issue was ever opened.** The Wave catalog has no upgrade issue, so the
   work was never on anyone's list.
4. **Nothing before mainnet asked the question.** Upgradeability is absent from the mainnet
   readiness notes and from the external security assessment. "Testnet
   Wasm == mainnet Wasm, deploy once" made a single immutable deployment feel finished
   rather than risky.

**Process fix:** a docs PR that describes contract behaviour must cite the function it
documents (file and name). Reviewers check the citation exists before merging.

## 4. Why sooner is cheaper

When this was written, on 13 September 2026, mainnet volume was our own verification
transactions and a handful of testers. It has grown since
([Real use](../README.md#real-use)), and each month makes a migration a bigger job.

## 5. What a redeploy costs

Measured from the original mainnet deployment (deployer
`GDWBFMW565JIDKUQZMGPS6SHRLM7ZIFVVRKBPBJZPJG6EOJQ7LDK3YVX`, 2026-08-21), fees charged on chain:

| Transaction | Fee |
|---|---|
| Upload wallet contract Wasm | 33.3089239 XLM |
| Upload factory Wasm | 5.9505297 XLM |
| Create factory contract | 0.0309962 XLM |
| `init` | 0.0119811 XLM |
| **Total** | **≈ 39.30 XLM (≈ $7 at 1 XLM = 0.178 USDC, 2026-09-13)** |

The Wasm uploads are almost all of it. v2 changes both contracts, so expect about the same
again. Building and proving v2 on testnet is free: Friendbot pays there.

## 6. Contracts v2 — scope

> **Read §9 first.** It recommends building v2 on OpenZeppelin's audited smart accounts instead of our own contract; if adopted, most of this list becomes configuration rather than code.

One contract release: tested on testnet first (free), then one mainnet factory redeploy.

- [ ] **Wallet `upgrade(new_wasm_hash)`, authorised only by that wallet's own signers**
      (`require_auth` on the wallet address, answered by `__check_auth`). **Never an operator
      key.** The current docs say to submit upgrades "using stellar CLI as operator" — building
      that would let whoever holds our admin key replace the code of every wallet and take the
      funds. That is the self-custody question reviewers will ask first.
- [x] **Factory `set_wasm_hash(new_hash)`, admin-gated** (the admin is already fixed at
      construction). Affects only wallets deployed afterwards. **Written, not deployed:**
      added to `contracts/factory/src/lib.rs` in commit
      `d93abe5cb66391d0aa4435bb1207a13444ae86c5` (#1171). It refuses to run before `init`,
      never touches an existing wallet and does not change any wallet address. It reaches
      mainnet only with the v2 factory redeploy above. The mainnet factory
      (`CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK`) does not have it and never will.
- [x] **Spend limits keyed per `(key_id, token contract)`** instead of one asset-blind sum.
      Shipped in the contract: each `(key, token)` pair carries its own cap, its own running
      total and its own rolling 24-hour window, and the amount is read per selector from the
      SEP-41 argument layout rather than from a fixed index. A key with no limits is
      unrestricted; a key with at least one limit is scoped to the tokens it has a budget for,
      and an unset token is **denied** rather than unlimited — the reasoning is in
      `contracts/invisible_wallet/src/policies/spend_limit.rs`. This reaches **new wallets
      only**: see the migration note in §2.
- [ ] **A batch entry point — `batch_execute(calls)` or a router — so one signature can cover
      many payments.** `execute(target, func, args)` (`contracts/invisible_wallet/src/lib.rs:450`)
      takes exactly one call, and a Soroban transaction carries one `InvokeHostFunction`, so N
      recipients means N signatures and N submissions. This is why #932 (V250, bulk payout) shipped
      with `MAX_ROWS_PER_TRANSACTION = 1`, paying row by row and saying so on screen: the feature's
      headline promise — *sign once, pay everyone* — is not implementable against the deployed
      contract. The fake-success bug is fixed; the capability is still missing, and it only arrives
      with a new factory. Whatever shape v2 takes, this is the one user-visible feature blocked
      purely by the contract.
- [ ] **Decide multi-wallet.** If yes: salt = `SHA-256(public_key ‖ index)`, with index 0
      defined as `SHA-256(public_key)` so the derivation formula is unchanged. Also needs a
      per-index fee-payer derivation (the PRF salt ends in `/v1`), index discovery on recovery
      (scan 0, 1, 2… to the first empty), and a wallet switcher on web and mobile. Ask users what
      they want it for first — separating savings may already be covered by the vault contract.
- [ ] Contract tests for all of the above, including: an operator key **cannot** upgrade a wallet.
- [ ] Reproducible build; update `contracts/expected-hashes.json` from the CI log.
- [ ] Deploy the new mainnet factory; update the factory id defaults in
      `frontend/mobile/lib/network.ts` and `frontend/wallet/lib/network.ts`, and any
      `*_FACTORY_CONTRACT_ID_MAINNET` env values.
- [ ] Migration for existing mainnet wallets: move balances from old wallet to new, with the
      app detecting an old-factory wallet and offering the move.
- [ ] Re-run the mainnet receipts (passkey spend, Soroswap swap) against the new factory and
      update `README.md`.

## 7. Do now — no contract work needed

- [x] **Correct `frontend/docs/pages/contract-upgrades.mdx`.** Mark both functions as *not
      implemented, planned for contracts v2*. It is public and describes guarantees we do not have.

## 8. Other open items from mainnet testing (September 2026)

- [x] **Community APK built 2026-09-13** (versionCode 2, EAS build `0368e19f`), includes: `2370245` send balance per source, `6a4ba72`
      PIN-only lockout + balance error, `bafda2b` swap from smart wallet, `4937b83` all-asset
      balance card, `df0dea3` spending from an undeployed smart wallet, `e203ae3` payout
      provider not named, `4e07eac` Earn per-asset deposits + mainnet pool, `76fdd79`
      background payment notifications, and the send-screen spending balance. `autoIncrement`
      (remote versionCode) is now set on the community profile. Tester checks: Earn deposit of
      USDC held in the smart wallet, withdraw all, a payment notification with the app closed.
- [ ] **Instant notifications** need server push (Expo push token + a sender watching mainnet);
      the background check is up to ~15 min and some Android battery managers skip it.
- [ ] **Vercel:** set `NEXT_PUBLIC_NETWORK=mainnet` for Production only (keep `testnet` for
      Preview/Development), after `7566bdd` is the live deploy; redeploy without build cache.
- [ ] **Browser-test deploy-later on mainnet:** create with no XLM → dashboard; lock/unlock →
      same wallet; fund spending address → add a backup passkey → contract deploys on chain.
- [ ] **Confirm recovery breadcrumbs are written on mainnet** (two data entries on the
      fee-payer after the dashboard loads once).
- [ ] **Funder account** for community drops: ~2.6 XLM per person (`scripts/fund-receivers.mjs`).
- [ ] **No-PRF passkey providers** (e.g. Samsung Pass, a vivo tester 2026-09-15) create unrecoverable wallets. **Partly done:** the create screen now says why (unsupported manager / closed prompt / error) and offers a retry that binds recovery while the spending account is still unfunded. Still open: prompt at
      creation, not just a warning afterwards.
- [x] **QuickNode mainnet RPC is a trial** (cliff ~18 Sept 2026). Fixed in code: the proxy now fails over to free public RPCs (Lightsail, Gateway.fm, sorobanrpc.com, Ankr), all checked against the calls Veil makes. **Live only once this reaches `main` (Vercel production).** No APK rebuild needed; the app talks to the proxy.

## 9. Decision: build v2 on OpenZeppelin smart accounts

**Status:** adopted 2026-12-08; built in `contracts-v2/` with a passkey + ML-DSA-65 hybrid (see `contracts-v2/README.md`) private accounts (ADR 0007) and allowances with a spending limit (ADR 0008); on testnet since 2026-12-08, not on mainnet · **Assessed:** 2026-09-22 against
`OpenZeppelin/stellar-contracts@a5bd8cb` (v0.7.1) and `stellar/smart-account-kit@9d22a96`.

Everything in §6 needs a new contract anyway, so this is the cheapest point to decide whether
v2 should be *our* contract at all. The
alternative is OpenZeppelin's smart account (`packages/accounts`) — the contract SDF's own
`smart-account-kit` deploys, and which `passkey-kit` points to for rules and policies. Veil
would keep the product (apps, SDK, cash-out, yield, agent) and stop maintaining a wallet
contract.

### What was checked, and where

Read in source, not from READMEs: the WebAuthn verifier
(`packages/accounts/src/verifiers/webauthn.rs`), the smart account and its storage
(`smart_account/`), the spending-limit policy, the reference account contract
(`examples/multisig-smart-account/account`), and SAK's mainnet deployment manifest and
deployer security notes. Audit coverage from the PDFs in `audits/`: the smart account,
WebAuthn verifier and spending limit are covered by **four rounds** — v0.5.0, its re-audit,
v0.6.0 and v0.7.0.

### What the account gives

| | In OpenZeppelin's account | Evidence |
|---|---|---|
| **Upgrades** (§1) | `upgrade` requires the account's own authorisation and ignores the operator argument: exactly the §6 rule "never an operator key" | `examples/.../account/src/contract.rs:89-93`: `e.current_contract_address().require_auth()` |
| **Opening a wallet** | No rp_id or origin is stored. SAK verifies each wallet's on-chain birth (deployer, salt, WASM, constructor signers and policies) and treats an address as usable only once that passes | SAK `docs/security-deterministic-deployer.md` |
| **Many wallets** | No global registry; each wallet is its own `CreateContractV2` deployment | SAK deployment manifest |
| **Signature format** | `AuthPayload` with explicit `context_rule_ids`, so every signing path can share one implementation | `smart_account/storage.rs:468` |
| **Spending limits** | They fail closed: any call under a limited rule that is not a well-formed `transfer` is `NotAllowed`. Negatives are `LessThanZero`. Limits change only with the account's authorisation, and a signer scoped to a token contract cannot authorise calls to the policy | `policies/spending_limit.rs:252-317, 347` |
| **Limits per token** | A limit can only stand on a `CallContract` rule, so a limit on USDC counts USDC and nothing else (`OnlyCallContractAllowed`) | `policies/spending_limit.rs:376` |
| **Recovery** | None built in: no guardian or timelock flow. See "What we give up" | — |
| **Adding signers** | Each signer gets its number from a counter that only rises (`NextSignerId`); canonical duplicate check on every signer set | `smart_account/storage.rs:1249, 543` |
| **Storage lifetime** | Account storage and every policy extend their TTLs | `storage.rs:1427`, policies |
| **WebAuthn parsing** | clientDataJSON is parsed as JSON; exact `type == "webauthn.get"` and exact challenge; UP, UV and backup-flag consistency checked | `verifiers/webauthn.rs:121-259` |
| **Replay protection** | The host's own auth-entry nonce | — |
| **Set-up** | Signers and policies are constructor arguments, duplicates rejected | `account/src/contract.rs:32` |
| **Agents** | An agent can have its own signer on a rule scoped to specific contracts, with a spending limit and a `valid_until`. It cannot move more than its allowance, whatever it is told | `smart_account/mod.rs` context rules |

### What we give up

- **Origin and RP-ID binding.** OpenZeppelin deliberately does not check them (documented at
  the top of `webauthn.rs`), and neither does passkey-kit: passkeys are already scoped to
  their relying party by the platform. Veil's checks were defence in depth.
- **Receiving before deployment.** Veil lets a new wallet receive to its counterfactual
  address and deploys on first spend. SAK shows an address as a deposit address only once the
  wallet stands and its birth is verified, so v2 deploys at creation instead.
  The cost per wallet is small (SDF's five instance deployments came to 0.09 XLM together),
  but it means a sponsored deploy on sign-up — and **the `passkey-kit` demo failure on
  2026-09-22 ("Resource fee exceeds configured maximum", `RelayerError [7002]`) is exactly
  this step hitting a relayer's fee cap.** Veil's own fee payer would sponsor it, with its own
  cap to set.
- **Guardian recovery with a timelock.** Not in the library. Options: (a) a second device's
  passkey as a normal signer — simplest, audited; (b) a guardian signer on its own rule — no
  delay; (c) a custom timelock policy — unaudited code of ours, reintroducing the risk this
  move is meant to remove. Start with (a).

### Caveats on "audited"

- SAK's mainnet artifacts are built from `stellar-contracts@1e513890`, **a later revision
  than the v0.7.0 audit scope**. Say "built on OpenZeppelin's audited smart-account library",
  and either pin to the audited tag or state the revision gap. Do not say "audited wallet".
- `smart-account-kit` itself (the TypeScript SDK, relayer proxy, indexer) is **unaudited** by
  its own README. Using its contracts does not require using its SDK.

### Cost and migration

- **Mainnet deploy cost drops to near zero.** SDF has already uploaded the account WASM
  (`1b5f4534…785a`) and deployed the WebAuthn verifier, the ed25519 verifier and all three
  policies (≈ 91 XLM in upload fees, paid by them). The verifier and policies have **no
  upgrade function and no owner**, so reusing them adds no trusted party — only their WASM
  hashes need checking against a reproducible build. Compare ≈ 40 XLM for our own v2 (§5).
- **Users keep their passkey.** A WebAuthn signer's key data is the 65-byte uncompressed
  P-256 public key (optionally followed by the credential id) — what Veil already stores.
  Migration is: deploy an OpenZeppelin account with the user's existing passkey as signer,
  then one passkey-signed transfer of each balance out of the old wallet. One prompt, no
  re-registration.
- **Mobile needs a spike.** SAK uses browser WebAuthn; the app uses `react-native-passkeys`.
  SAK's generated bindings for transaction building, plus our own passkey adapter, is the
  likely path. Unmeasured — do not estimate it until the spike is done.

### Recommendation

Adopt OpenZeppelin smart accounts for v2; do not build our own contract v2.

1. It covers more of §6 than our own v2 would, with code that has had four audit rounds.
2. It replaces the most expensive line, an audit of a wallet contract of our own, with
   "composes OpenZeppelin's audited library".
3. It is cheaper to deploy, and SDF already runs the same contracts on mainnet, so reviewers
   will recognise the stack.

**Before committing:** the mobile passkey spike; a testnet end-to-end (create → receive →
spend → swap → cash-out) against SDF's testnet deployment; a check that our fee payer can
sponsor account creation under a sensible cap; and a reproducible-build check of the shared
contracts' WASM hashes.

If adopted, §6 is superseded: the upgrade, spend-limit and multi-wallet items become
configuration (rules and policies) rather than contract code, and the factory items go away.

## 10. Quantum-safe signer

**Status:** built and deployed on testnet since 2026-12-08 as part of the §9 decision
(PR #1571); not on mainnet. This section records how the signer works and answers the
questions the v2 design had to settle: how two signer algorithms coexist, which ML-DSA
parameter set, what verification costs, and whether adding a signer keeps the address.
Implementation detail and current status live in `contracts-v2/README.md`.

### How a v2 wallet holds two signer algorithms

The account is OpenZeppelin's smart account (`contracts-v2/account/src/contract.rs`).
Its `__check_auth` delegates to the library's `do_check_auth`, which checks the
signatures presented against the wallet's context rules. The owner's rule (id 0,
created in the constructor) holds two external signers and no policy, and a rule with
no policy requires **every** signer — so both keys must sign every payment, signer
change and upgrade:

- `External(webauthn_verifier, 65-byte P-256 public key)` — the passkey, checked by
  OpenZeppelin's WebAuthn verifier.
- `External(mldsa_verifier, SHA-256 of the ML-DSA-65 public key)` — the post-quantum
  key, checked by Veil's own verifier (`contracts-v2/mldsa-verifier/src/contract.rs`,
  not covered by OpenZeppelin's audit).

The ML-DSA signer is stored as a hash because a signer holds at most 256 bytes of key
data and the public key is 1,952 bytes. The key therefore travels with each signature
(alongside the 3,309-byte signature); the verifier hashes the supplied key, refuses it
if it does not match the registered hash, and only then calls the Protocol 30 host
function `ml_dsa_65_verify` (CAP-87), so verification runs in Stellar Core rather than
in contract code. Both keys sign the same 32-byte auth digest, which binds the network,
the wallet address, the call and the context rules; the ML-DSA signature is additionally
made under the fixed FIPS 204 context string `veil-smart-account/ml-dsa-65/v1`, so a
signature made for any other purpose with the same key does not verify here.

Requiring both is deliberate: if a quantum computer breaks P-256, the ML-DSA key still
stands; if ML-DSA or the young libraries around it turn out to be flawed, the passkey
still stands. It protects authorisation inside the contract only — the transaction
envelope is still signed by an Ed25519 account, which Stellar cannot protect until a
later protocol stage.

### Which parameter set, and why

**ML-DSA-65** (FIPS 204 security category 3). CAP-87 added host functions for all three
parameter sets (`ml_dsa_44_verify`, `ml_dsa_65_verify`, `ml_dsa_87_verify`), so any of
them can be verified in Stellar Core. The choice is security against size.

| Parameter set | Category | Public key | Signature | Host verification |
|---|---|---|---|---|
| ML-DSA-44 | 2 | 1,312 B | 2,420 B | Yes (CAP-87) |
| **ML-DSA-65** | **3** | **1,952 B** | **3,309 B** | **Yes (CAP-87)** |
| ML-DSA-87 | 5 | 2,592 B | 4,627 B | Yes (CAP-87) |

Category 3 is also the middle of the range: a step above the minimum category NIST
standardised, without paying -87's larger keys and signatures on every spend. Since the
public key and signature travel with each authorisation, their size is a per-spend fee
cost, which is the reason not to reach for -87 by default.

### What verification costs, measured

Measured on testnet on 2026-12-08 (`contracts-v2/README.md`, "Measured"). These are
whole hybrid payments — passkey verification, ML-DSA verification, the token transfer
and the envelope together — not an isolated ML-DSA verification, which has not been
measured separately:

| Measurement | Instructions | Fee |
|---|---|---|
| Hybrid token transfer, test host | ≈ 8.3 M (limit 400 M) | — |
| Payment from the main account, testnet | 9.1 M | 0.064 XLM |
| Payment from a private account, testnet | 6.2 M | 0.062 XLM |

So the quantum-safe signer does not make a spend unaffordable: a two-key payment costs
about six hundredths of an XLM in fees on testnet. An isolated per-verification figure
should be measured before mainnet if the fee budget ever needs it; until then, quote the
whole-payment numbers above and say that is what they are.

### Does the address survive adding a signer?

**For a v1 wallet: no.** The deployed wallet verifies P-256 passkeys and cannot be
upgraded (§1, §2), so there is no way to add an ML-DSA signer to it. Moving to v2 means
a new contract at a new address, with funds moved across by ordinary passkey-signed
transfers. Veil cannot promise existing mainnet users a quantum-safe signer at the
address they already hold money at, and should not imply otherwise.

**For a v2 wallet: yes.** Signers are storage in the account contract, not part of its
address. `batch_add_signer` (`contracts-v2/account/src/contract.rs`) adds signers to an
existing context rule in place; it requires the wallet's own authorisation
(`e.current_contract_address().require_auth()`), so under the owner's rule both current
keys must approve the change, and no operator key can add a signer to someone else's
wallet. The contract is not redeployed and the address does not change. A signer added
to the owner's rule becomes one more key that must sign everything, because that rule has
no policy. So a second device is added as a second context rule with its own two keys
(`add_context_rule`), and a key is replaced by adding the new one and then removing the
old one (`remove_signer`). A future algorithm needs only a new verifier contract. Each of
these needs the wallet's own authorisation, and none of them changes the address. That is
the property SDF is promising enterprises, and v2 has it; v1 never will.
