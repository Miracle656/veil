#![no_std]
#[cfg(test)]
extern crate alloc;
use soroban_sdk::{
    contract, contractimpl, contracterror,
    Env, Address, Bytes, BytesN, Vec, Symbol, Val,
    auth::Context, FromVal, TryFromVal, TryIntoVal, symbol_short, Map};

mod auth;
mod storage;
mod recovery;
pub mod session_key;
pub mod policies;
pub mod sep41;
#[cfg(test)]
mod auth_failure_tests;
#[cfg(test)]
mod guardian_test;
#[cfg(test)]
mod batch_tests;
#[cfg(test)]
mod recovery_slot_test;
#[cfg(test)]
mod operator_refusal_tests;
#[cfg(test)]
mod spend_limit_tests;
#[cfg(test)]
mod webauthn_fixture;
use storage::{DataKey, AllowanceKey};
pub use recovery::{PendingRecoveryStatus, RecoverySource};

/// Recovery timelock duration: 3 days in seconds.
const RECOVERY_DELAY_SECONDS: u64 = 259_200;

/// The most WebAuthn origins one wallet accepts. A passkey has one `rp_id` on
/// every platform but a different origin on each (web, the Android app, ...),
/// so the wallet holds a short list. `__check_auth` walks it on every spend.
const MAX_ORIGINS: u32 = 4;


#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum WalletError {
    AlreadyInitialized          = 1,
    InvalidSignatureFormat      = 2,
    SignerNotAuthorized         = 3,
    InvalidPublicKey            = 4,
    InvalidSignature            = 5,
    SignatureVerificationFailed = 6,
    InvalidChallenge            = 7,
    /// The rpIdHash in authenticatorData does not match SHA-256(stored rp_id).
    /// This means the assertion was produced for a different domain.
    RpIdMismatch                = 8,
    /// The origin field in clientDataJSON does not match the stored origin.
    /// This means the assertion was produced on a different website.
    OriginMismatch              = 9,
    /// Cannot remove the last remaining signer — wallet would become inaccessible.
    CannotRemoveLastSigner      = 10,
    /// The signer index does not exist in the signers map.
    SignerNotFound              = 11,
    /// Guardian recovery was requested but no guardian is set on this wallet.
    NoGuardianSet               = 12,
    /// A recovery is already pending — cannot start another one.
    /// Returned only by wallets deployed before #1182, by either recovery
    /// system; current wallets return `GuardianRecoveryPending` or
    /// `RecoveryKeyRequestPending` instead. Kept so clients can still decode
    /// errors from those wallets.
    RecoveryAlreadyPending      = 13,
    /// No recovery is pending in either recovery system — nothing to complete
    /// or cancel.
    RecoveryNotPending          = 14,
    /// The recovery timelock has not yet expired.
    RecoveryTimelockActive      = 15,
    /// The submitted nonce does not match the on-chain nonce (replay or out-of-order).
    NonceMismatch               = 16,
    /// The allowance is insufficient for this transfer.
    InsufficientAllowance       = 17,
    /// The allowance has expired.
    AllowanceExpired            = 18,
    /// The session key's expiry timestamp has passed.
    SessionKeyExpired           = 19,
    /// A session key call violates its ACL (wrong target, selector, or cumulative budget exceeded).
    SessionKeyAclViolation      = 20,
    /// The replacement key passed to `rotate_signer` is already a registered signer.
    SignerAlreadyExists         = 21,
    /// No recovery key is set on this wallet.
    NoRecoveryKeySet            = 22,
    /// The per-key 24-hour spend limit has been reached.
    SpendLimitExceeded          = 23,
    // authenticatorData shorter than rpIdHash(32)+flags(1)+signCount(4).
    InvalidAuthData             = 24,
    // The authenticator did not report User Present (UP) and User Verified (UV);
    // the frontend requests `userVerification: 'required'`, so a legitimate
    // assertion always sets both. Enforces "biometrics gate every transaction".
    UserVerificationRequired    = 25,
    // clientDataJSON is not a `webauthn.get` assertion (cross-ceremony confusion).
    InvalidCeremonyType         = 26,
    // A negative transfer amount was presented against an allowance.
    NegativeAmount              = 27,
    /// The recovery slot is held by a guardian recovery (`initiate_recovery`).
    /// Returned when starting a recovery in either system, or when calling
    /// `finalize_recovery` while it is the guardian's recovery that is pending.
    GuardianRecoveryPending     = 28,
    /// The recovery slot is held by a recovery-key request (`request_recovery`).
    /// Returned when starting a recovery in either system, or when calling
    /// `complete_recovery` while it is the recovery key's request that is pending.
    RecoveryKeyRequestPending   = 29,
    /// A key that has spend limits tried to move a token it has no budget
    /// for. A limit is denominated in one token, and a scoped key may only
    /// move the tokens it has been given a budget for.
    SpendLimitTokenNotAllowed   = 30,
    /// A key that has spend limits tried to make a call whose token movement
    /// cannot be determined, so it cannot be budgeted.
    SpendLimitUnsupportedCall   = 31,
    /// `init` was given no origin, an empty one, or more than `MAX_ORIGINS`.
    InvalidOrigins              = 32,
}

#[contract]
pub struct InvisibleWallet;

#[contractimpl]
impl InvisibleWallet {
    /// Initialise the wallet with its first signer and domain-binding parameters.
    ///
    /// `rp_id`   - the WebAuthn relying party ID (e.g. `"localhost"` for dev,
    ///             `"veil.app"` for production). Must match the domain that
    ///             serves the frontend. Keep it configurable - do not hardcode.
    ///
    /// `origin`  - the exact WebAuthn origin (e.g. `"https://veil.app"`).
    ///             Must match the `origin` field the browser embeds in every
    ///             clientDataJSON for this deployment.
    pub fn init(
        env: Env,
        initial_signer: BytesN<65>,
        rp_id: Bytes,
        origins: Vec<Bytes>,
    ) -> Result<(), WalletError> {
        if storage::signer_count(&env) > 0 {
            return Err(WalletError::AlreadyInitialized);
        }
        if origins.is_empty() || origins.len() > MAX_ORIGINS || origins.iter().any(|o| o.is_empty())
        {
            return Err(WalletError::InvalidOrigins);
        }
        storage::init_signers(&env, &initial_signer);
        storage::set_rp_id(&env, &rp_id);
        storage::set_origins(&env, &origins);
        // Step 0 — Initialise nonce to 0 (explicitly, though storage helper defaults to 0).
        env.storage().instance().set(&DataKey::Nonce, &0u64);
        Ok(())
    }

    /// Add a new signer key to the wallet. Requires authorization from the
    /// contract itself (i.e. an existing signer must authorize via `__check_auth`).
    /// Returns the index assigned to the new signer.
    ///
    /// Rejects a key that is already a registered signer with
    /// `SignerAlreadyExists`, mirroring `rotate_signer`. Without this check a
    /// duplicate would occupy a second slot and the same device would count
    /// twice toward the last-signer guard.
    pub fn add_signer(env: Env, new_public_key: BytesN<65>) -> Result<u32, WalletError> {
        env.current_contract_address().require_auth();
        storage::add_signer(&env, &new_public_key).ok_or(WalletError::SignerAlreadyExists)
    }

    /// Remove a signer by index. Requires authorization from the contract.
    /// Rejects removal if it would leave the wallet with zero signers.
    ///
    /// Indices are sparse after a middle removal: the map keeps its original
    /// keys, so `signer_count` (the number of live entries) is what the
    /// last-signer guard must use, not the highest index. A wallet with
    /// signers at `{0, 2}` has count 2 and may lose one of them, but never
    /// both. `add_signer` allocates from a monotonic counter, so the freed
    /// index 1 is never reused and no cached client index can be silently
    /// rebound to a different key.
    pub fn remove_signer(env: Env, index: u32) -> Result<(), WalletError> {
        env.current_contract_address().require_auth();

        if storage::signer_count(&env) <= 1 {
            return Err(WalletError::CannotRemoveLastSigner);
        }

        if !storage::remove_signer(&env, index) {
            return Err(WalletError::SignerNotFound);
        }

        Ok(())
    }

    /// Atomically replace a registered signer key (`old_public_key`) with a new
    /// one (`new_public_key`) — the device-rotation flow for a lost or replaced
    /// passkey.
    ///
    /// Requires authorization from the contract itself, so an *existing* signer
    /// must authorize the call via `__check_auth`. This means only the current
    /// owner can rotate the key: a lost device cannot be silently swapped out by
    /// a third party.
    ///
    /// The new key takes over the **same index** as the old one, so the signer
    /// set size is unchanged and — critically — the wallet's contract address and
    /// balances are untouched. No redeploy is needed.
    ///
    /// Rotation is the only operation that reuses an index. A client that
    /// cached the index of the rotated key will find a different key there
    /// afterwards; that is intentional (the slot is the identity, the key is
    /// the credential) and is why `add_signer` never reuses a freed index.
    ///
    /// Errors:
    /// * `InvalidPublicKey`     — `old` and `new` are the same key (no-op).
    /// * `SignerAlreadyExists`  — `new_public_key` is already registered.
    /// * `SignerNotFound`       — `old_public_key` is not a registered signer.
    pub fn rotate_signer(
        env: Env,
        old_public_key: BytesN<65>,
        new_public_key: BytesN<65>,
    ) -> Result<(), WalletError> {
        env.current_contract_address().require_auth();

        if old_public_key == new_public_key {
            return Err(WalletError::InvalidPublicKey);
        }

        // Reject collapsing two slots into a duplicate key.
        if storage::has_signer(&env, &new_public_key) {
            return Err(WalletError::SignerAlreadyExists);
        }

        if !storage::replace_signer(&env, &old_public_key, &new_public_key) {
            return Err(WalletError::SignerNotFound);
        }

        Ok(())
    }

    /// Called by the Soroban runtime to authorize a transaction.
    ///
    /// Three credential branches are handled, tried in order:
    ///
    /// **Branch 1 — Allowance (spender Address)**
    ///   `signature` is an `Address`. The spender presents itself and the
    ///   on-chain allowance record is debited. No cryptographic work needed
    ///   because `spender.require_auth()` already verified the spender's sig.
    ///
    /// **Branch 2 — Session key `Vec<Val>[key_id, ed25519_sig, nonce]`**
    ///   `signature` is a `Vec<Val>` with exactly 3 elements:
    ///     [0] `BytesN<32>` — key_id (storage lookup handle, NOT a secret)
    ///     [1] `BytesN<64>` — ed25519 signature of `signature_payload`
    ///     [2] `u64`        — current contract nonce (replay binding)
    ///
    ///   Authorization requires:
    ///   1. An ed25519 signature over `signature_payload` that verifies against
    ///      the public key registered in the ACL for `key_id`.  The key_id is
    ///      public; possession of it is NOT sufficient — the holder must produce
    ///      a fresh signature on the host-provided payload for every call.
    ///   2. The submitted nonce matches the on-chain nonce (contract-level replay
    ///      protection, in addition to the host-level auth nonce).
    ///   3. All ACL constraints pass: expiry, target contract, selector, and
    ///      cumulative spend within `amount_cap`.
    ///   4. On success the contract nonce is incremented.
    ///
    /// **Branch 3 — WebAuthn `Vec<Val>[pubkey, auth_data, client_data_json, sig, nonce]`**
    ///   Standard passkey / WebAuthn flow.
    pub fn __check_auth(
        env: Env,
        signature_payload: BytesN<32>,
        signature: Val,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), WalletError> {
        // ── Branch 1: Allowance (spender address) ─────────────────────────────
        if let Ok(spender) = Address::try_from_val(&env, &signature) {
            spender.require_auth();

            for context in _auth_contexts.iter() {
                let Context::Contract(c) = context else {
                    return Err(WalletError::SignerNotAuthorized);
                };

                // We only allow token transfers via allowance
                if c.fn_name != Symbol::new(&env, "transfer") {
                    return Err(WalletError::SignerNotAuthorized);
                }

                if c.args.len() != 3 {
                    return Err(WalletError::SignerNotAuthorized);
                }

                let from = Address::try_from_val(&env, &c.args.get(0).unwrap())
                    .map_err(|_| WalletError::SignerNotAuthorized)?;
                if from != env.current_contract_address() {
                    return Err(WalletError::SignerNotAuthorized);
                }

                let amount = i128::try_from_val(&env, &c.args.get(2).unwrap())
                    .map_err(|_| WalletError::SignerNotAuthorized)?;

                let token = c.contract;

                let key = storage::DataKey::Allowance(AllowanceKey {
                    spender: spender.clone(),
                    token: token.clone(),
                });

                let mut allowance: storage::Allowance = env
                    .storage()
                    .persistent()
                    .get(&key)
                    .ok_or(WalletError::InsufficientAllowance)?;

                if let Some(expiry) = allowance.expiry {
                    // Same clock-skew-tolerant comparison as session keys; see
                    // `crate::auth::expiration`.
                    auth::expiration::ensure_not_expired(
                        env.ledger().timestamp(),
                        expiry,
                        WalletError::AllowanceExpired,
                    )?;
                }

                // A negative amount would pass the `>` check below and then
                // *inflate* the allowance via `-= amount`. The SAC rejects
                // negative transfers in practice, but the guard belongs here.
                if amount < 0 {
                    return Err(WalletError::NegativeAmount);
                }

                if amount > allowance.amount {
                    return Err(WalletError::InsufficientAllowance);
                }

                allowance.amount -= amount;
                env.storage().persistent().set(&key, &allowance);
            }

            return Ok(());
        }

        // ── Branch 2: Session key ──────────────────────────────────────────────
        //
        // Signature format: Vec<Val>[key_id: BytesN<32>, ed25519_sig: BytesN<64>, nonce: u64]
        //
        // The key_id is a public storage handle.  Authorization requires a
        // valid ed25519 signature over `signature_payload` — possession of
        // key_id alone is not sufficient.
        if let Ok(parts) = Vec::<Val>::try_from_val(&env, &signature) {
            if parts.len() == 3 {
                if let (Ok(key_id), Ok(ed25519_sig), Ok(nonce)) = (
                    BytesN::<32>::try_from_val(&env, &parts.get(0).unwrap()),
                    BytesN::<64>::try_from_val(&env, &parts.get(1).unwrap()),
                    u64::try_from_val(&env, &parts.get(2).unwrap()),
                ) {
                    // Step 1 — Load the ACL to obtain the registered public key.
                    let acl = session_key::get_acl(&env, &key_id)
                        .ok_or(WalletError::SignerNotAuthorized)?;

                    // Step 2 — Cryptographic verification.
                    //
                    // `ed25519_verify` panics (host error → transaction failure)
                    // if the signature is invalid.  This ensures the session key
                    // holder MUST possess the registered private key; presenting
                    // the key_id alone cannot authorize anything.
                    //
                    // `signature_payload` is the host-computed hash of the
                    // authorized invocation — it commits to the transaction
                    // contents, preventing cross-transaction replay even without
                    // the contract nonce.
                    env.crypto().ed25519_verify(
                        &acl.pubkey,
                        &Bytes::from(signature_payload.clone()),
                        &ed25519_sig,
                    );

                    // Step 3 — Contract-level nonce check (additional replay binding).
                    //
                    // The Soroban host already binds auth to a per-transaction
                    // sequence; this contract nonce provides a second layer that
                    // is consistent with the WebAuthn path and ensures session
                    // keys cannot be replayed even if the host layer were bypassed.
                    let stored_nonce = storage::get_nonce(&env);
                    if nonce != stored_nonce {
                        return Err(WalletError::NonceMismatch);
                    }

                    // Step 4 — ACL enforcement (expiry, target, selector, cumulative budget).
                    for context in _auth_contexts.iter() {
                        let Context::Contract(c) = context else {
                            return Err(WalletError::SignerNotAuthorized);
                        };
                        // Arguments are read per selector (unknown selectors and
                        // malformed args are refused, never guessed at).
                        let effect =
                            session_key::extract_call_effect(&env, &c.fn_name, &c.args)?;
                        session_key::enforce(
                            &env,
                            &key_id,
                            &c.contract,
                            &c.fn_name,
                            effect.amount,
                            effect.payee.as_ref(),
                        )?;
                    }

                    // Step 5 — Advance the contract nonce (must happen after all checks).
                    storage::increment_nonce(&env);

                    return Ok(());
                }
            }
        }

        // ── Branch 3: Standard WebAuthn ───────────────────────────────────────
        //
        // The `signature` Val must encode a Vec<Val> with 5 elements:
        //   [0] BytesN<65>  - uncompressed P-256 public key (0x04 || x || y)
        //   [1] Bytes       - WebAuthn authenticatorData
        //   [2] Bytes       - WebAuthn clientDataJSON (must contain base64url(signature_payload) as challenge)
        //   [3] BytesN<64>  - raw P-256 ECDSA signature (r || s)
        //   [4] u64         - contract nonce
        //
        // Verification order:
        //   1. Parse and validate signature format
        //   2. Check signer is registered
        //   3. Verify nonce
        //   4. Verify ECDSA signature + challenge binding
        //   5. Verify rpIdHash binding  -> RpIdMismatch
        //   6. Verify origin binding    -> OriginMismatch
        let parts: Vec<Val> = Vec::try_from_val(&env, &signature)
            .map_err(|_| WalletError::InvalidSignatureFormat)?;

        if parts.len() != 5 {
            return Err(WalletError::InvalidSignatureFormat);
        }

        let public_key: BytesN<65> = parts
            .get(0).ok_or(WalletError::InvalidSignatureFormat)?
            .try_into_val(&env).map_err(|_| WalletError::InvalidSignatureFormat)?;

        let auth_data: Bytes = parts
            .get(1).ok_or(WalletError::InvalidSignatureFormat)?
            .try_into_val(&env).map_err(|_| WalletError::InvalidSignatureFormat)?;

        let client_data_json: Bytes = parts
            .get(2).ok_or(WalletError::InvalidSignatureFormat)?
            .try_into_val(&env).map_err(|_| WalletError::InvalidSignatureFormat)?;

        let sig_bytes: BytesN<64> = parts
            .get(3).ok_or(WalletError::InvalidSignatureFormat)?
            .try_into_val(&env).map_err(|_| WalletError::InvalidSignatureFormat)?;

        let nonce: u64 = parts
            .get(4).ok_or(WalletError::InvalidSignatureFormat)?
            .try_into_val(&env).map_err(|_| WalletError::InvalidSignatureFormat)?;

        // Step 1 — Check registered signer
        if !storage::has_signer(&env, &public_key) {
            return Err(WalletError::SignerNotAuthorized);
        }

        // Step 2 — Nonce validation (MUST match exactly)
        let stored_nonce = storage::get_nonce(&env);
        if nonce != stored_nonce {
            return Err(WalletError::NonceMismatch);
        }

        // Step 3 — ECDSA + challenge verification.
        auth::verify_webauthn(
            &env,
            &signature_payload,
            public_key.clone(),
            auth_data.clone(),
            client_data_json.clone(),
            sig_bytes,
        )?;

        // Step 4 — RP ID binding.
        let rp_id = storage::get_rp_id(&env).ok_or(WalletError::RpIdMismatch)?;
        auth::verify_rp_id(&env, &rp_id, &auth_data)?;

        // Step 5 — Origin binding: the assertion must come from one of the
        // origins fixed at init.
        let origins = storage::get_origins(&env).ok_or(WalletError::OriginMismatch)?;
        auth::verify_origin_in(&client_data_json, &origins)?;

        // Step 6 — Per-key, per-token 24-hour spend limits.
        //
        // A limit is denominated in one token: each (key, token) pair carries
        // its own cap, its own running total and its own rolling window. The
        // old shape summed every amount in the authorization whatever asset
        // it was in, so one cap meant 100 XLM or 100 USDC depending on what
        // moved — see `policies::spend_limit` for the full reasoning.
        //
        // A key with no limits at all is unrestricted and is not touched
        // here, so no existing wallet changes behaviour.
        if policies::spend_limit::has_limits(&env, &public_key) {
            for context in _auth_contexts.iter() {
                let Context::Contract(c) = context else {
                    // A host-function context (a contract creation) moves no
                    // token we can account for. A scoped key may not make a
                    // call that cannot be budgeted.
                    policies::spend_limit::enforce_unmetered(&env, &public_key)?;
                    continue;
                };

                // The amount is read per selector: the token interface does
                // not agree on where the amount sits — `transfer` puts it at
                // index 2, `transfer_from` at 3, `burn` at 1. Reading a fixed
                // index is how the old sum came to add up an `Address` to a
                // budget.
                let amount = match sep41::describe(&env, &c.fn_name, &c.args) {
                    Ok(effect) => effect.amount,
                    Err(_) => {
                        policies::spend_limit::enforce_unmetered(&env, &public_key)?;
                        continue;
                    }
                };

                // The contract being authorized *is* the token: for a
                // SEP-41 transfer it is the token contract whose balance
                // moves, and for the native asset it is the native asset
                // contract.
                policies::spend_limit::enforce(&env, &public_key, &c.contract, amount)?;
            }
        }

        // Step 7 — Increment nonce ONLY after all checks pass.
        storage::increment_nonce(&env);

        Ok(())
    }

    /// Return the current monotonic nonce for this wallet.
    pub fn get_nonce(env: Env) -> u64 {
        storage::get_nonce(&env)
    }

    pub fn has_signer(env: Env, key: BytesN<65>) -> bool {
        storage::has_signer(&env, &key)
    }

    pub fn get_signers(env: Env) -> Map<u32, BytesN<65>> {
        storage::get_signers(&env)
    }

    pub fn execute(env: Env, target: Address, func: Symbol, args: Vec<Val>) {
        env.current_contract_address().require_auth();
        env.invoke_contract::<Val>(&target, &func, args);
    }

    /// Set spending limit for a specific token and spender.
    ///
    /// Requires passkey authorization (i.e. from the contract itself).
    pub fn approve(
        env: Env,
        spender: Address,
        token: Address,
        amount: i128,
        expiry: Option<u64>,
    ) {
        env.current_contract_address().require_auth();

        if amount < 0 {
            panic!("Amount must be non-negative");
        }

        let key = storage::DataKey::Allowance(AllowanceKey { spender, token });

        if amount == 0 {
            env.storage().persistent().remove(&key);
        } else {
            let allowance = storage::Allowance { amount, expiry };
            env.storage().persistent().set(&key, &allowance);
        }
    }

    /// Revoke an allowance previously granted via `approve`.
    ///
    /// Requires passkey authorization (i.e. from the contract itself).
    /// This is equivalent to calling `approve(spender, token, 0, None)`.
    pub fn revoke_allowance(env: Env, spender: Address, token: Address) {
        env.current_contract_address().require_auth();
        let key = storage::DataKey::Allowance(AllowanceKey { spender, token });
        env.storage().persistent().remove(&key);
    }

    /// Get the current allowance for a spender and token.
    pub fn get_allowance(env: Env, spender: Address, token: Address) -> Option<storage::Allowance> {
        let key = storage::DataKey::Allowance(AllowanceKey { spender, token });
        env.storage().persistent().get(&key)
    }

    /// Set or update the guardian address for this wallet.
    ///
    /// Only callable by the current wallet signer (authenticated via __check_auth).
    /// The guardian is authorized to initiate key recovery if the signer key is lost.
    ///
    /// # Arguments
    /// * `env` - The Soroban environment handle.
    /// * `guardian` - The `Address` of the new guardian.
    pub fn set_guardian(env: Env, guardian: Address) {
        // Require that the contract itself (i.e. the wallet signer) authorizes this call.
        env.current_contract_address().require_auth();

        env.storage().persistent().set(&DataKey::Guardian, &guardian);

        env.events().publish(
            (symbol_short!("guardian"), symbol_short!("set")),
            guardian,
        );
    }

    /// Initiate a guardian recovery to replace the wallet signer key.
    ///
    /// Only callable by the designated guardian. Records the new public key
    /// and starts a timelock countdown. After the timelock expires,
    /// `complete_recovery` can be called to finalize the key replacement.
    ///
    /// # Arguments
    /// * `env` - The Soroban environment handle.
    /// * `new_public_key` - The 65-byte uncompressed public key of the new signer.
    ///
    /// # Errors
    /// * `WalletError::NoGuardianSet` - if no guardian has been configured.
    /// * `WalletError::GuardianRecoveryPending` - if a guardian recovery is already in progress.
    /// * `WalletError::RecoveryKeyRequestPending` - if a recovery-key request is in progress.
    pub fn initiate_recovery(env: Env, new_public_key: BytesN<65>) -> Result<(), WalletError> {
        // Verify a guardian is set
        let guardian: Address = env.storage()
            .persistent()
            .get(&DataKey::Guardian)
            .ok_or(WalletError::NoGuardianSet)?;

        // Require guardian authorization
        guardian.require_auth();

        // Take the single recovery slot shared with the recovery-key path;
        // refuses while either system has a recovery pending.
        let recovery_unlock_time = recovery::claim_slot(
            &env,
            RecoverySource::Guardian,
            &new_public_key,
            RECOVERY_DELAY_SECONDS,
        )?;

        env.events().publish(
            (symbol_short!("recovery"), symbol_short!("init")),
            (new_public_key, recovery_unlock_time),
        );

        Ok(())
    }

    /// Complete a pending guardian recovery after the timelock has expired.
    ///
    /// This function is permissionless - anyone can call it once the timelock
    /// has expired. It replaces the wallet signer with the new public key
    /// that was specified during `initiate_recovery`.
    ///
    /// # Errors
    /// * `WalletError::RecoveryNotPending` - if no recovery is pending in either system.
    /// * `WalletError::RecoveryKeyRequestPending` - if the pending recovery is a
    ///   recovery-key request; complete it with `finalize_recovery`.
    /// * `WalletError::RecoveryTimelockActive` - if the timelock has not yet expired.
    pub fn complete_recovery(env: Env) -> Result<(), WalletError> {
        // Retrieve pending recovery
        let pending = recovery::pending_for(&env, RecoverySource::Guardian)?;

        // Verify timelock has expired
        if env.ledger().timestamp() < pending.recovery_unlock_time {
            return Err(WalletError::RecoveryTimelockActive);
        }

        // Replace every signer with the recovered key and release the slot.
        // Why replace rather than merge: see `recovery::install_recovered_signer`.
        recovery::install_recovered_signer(&env, RecoverySource::Guardian, &pending.new_public_key);

        env.events().publish(
            (symbol_short!("recovery"), symbol_short!("done")),
            pending.new_public_key,
        );

        Ok(())
    }

    /// Cancel the pending recovery, whichever system started it.
    ///
    /// Only callable by the current wallet signer (the contract itself must
    /// authorize). This allows a wallet owner who still has their key to
    /// abort an unwanted or malicious recovery attempt. A guardian recovery
    /// and a recovery-key request share one slot, so on success nothing is
    /// left pending; `cancel_recovery_request` behaves identically.
    ///
    /// # Errors
    /// * `WalletError::RecoveryNotPending` - if no recovery is pending in either system.
    pub fn cancel_recovery(env: Env) -> Result<(), WalletError> {
        // Require current signer authorization
        env.current_contract_address().require_auth();

        let cancelled = recovery::cancel_any(&env)?;

        env.events().publish(
            (symbol_short!("recovery"), symbol_short!("cancel")),
            cancelled,
        );

        Ok(())
    }

    /// The pending recovery, if any: which system started it, the key it will
    /// install and when it unlocks. `None` means nothing is counting down.
    pub fn get_pending_recovery(env: Env) -> Option<PendingRecoveryStatus> {
        recovery::pending(&env)
    }

    /// Register a scoped session key with an ACL.
    ///
    /// The caller must supply the ed25519 public key (`pubkey`) of the session
    /// key holder in addition to the `key_id` storage handle.  Every future
    /// `__check_auth` call using this key must carry an ed25519 signature of
    /// `signature_payload` produced by the corresponding private key.
    ///
    /// Requires wallet owner authorization (existing signer via `__check_auth`).
    pub fn register_session_key(
        env: Env,
        pubkey: BytesN<32>,
        key_id: BytesN<32>,
        target_contract: Address,
        selector: Symbol,
        amount_cap: i128,
        expiry: u64,
    ) {
        env.current_contract_address().require_auth();
        session_key::register(&env, key_id, session_key::SessionKeyAcl {
            pubkey,
            target_contract,
            selector,
            amount_cap,
            spent: 0,
            expiry,
            payees: Vec::new(&env),
            per_call_max: None,
        });
    }

    /// Register a session key that also constrains who may be paid and how
    /// much a single call may spend.
    ///
    /// - `payees`: allowed recipients (`to` of `transfer`/`transfer_from`,
    ///   `spender` of `approve`). Non-empty means any other recipient, and any
    ///   call with no recipient, is rejected. Empty means unconstrained, exactly
    ///   like [`register_session_key`].
    /// - `per_call_max`: optional ceiling for one call, on top of `amount_cap`.
    ///
    /// Requires wallet owner authorization. Like `register_session_key`, this
    /// exists only in deployments of this contract version; the deployed
    /// (non-upgradeable) wallets are unaffected.
    pub fn register_session_key_scoped(
        env: Env,
        pubkey: BytesN<32>,
        key_id: BytesN<32>,
        target_contract: Address,
        selector: Symbol,
        amount_cap: i128,
        expiry: u64,
        payees: Vec<Address>,
        per_call_max: Option<i128>,
    ) {
        env.current_contract_address().require_auth();
        session_key::register(&env, key_id, session_key::SessionKeyAcl {
            pubkey,
            target_contract,
            selector,
            amount_cap,
            spent: 0,
            expiry,
            payees,
            per_call_max,
        });
    }

    /// Immediately revoke a session key.
    /// Requires the wallet owner to authorize.
    pub fn revoke_session_key(env: Env, key_id: BytesN<32>) {
        env.current_contract_address().require_auth();
        session_key::revoke(&env, &key_id);
    }

    /// Set a 24-hour rolling spend limit for a WebAuthn signer key, in one
    /// specific token.
    ///
    /// The cap is denominated in `token` — the base units of that one token
    /// contract. A cap of `100_000_000` on the native asset contract is one
    /// XLM per 24 hours and means nothing on any other contract: the wallet
    /// has no price oracle, so a cap cannot mean one thing in two assets.
    ///
    /// Each (key, token) pair has its own cap and its own rolling window.
    /// Setting a limit on one token does not touch another token's budget.
    ///
    /// A key that has at least one limit is *scoped* to the tokens it has a
    /// budget for: moving any other token is refused
    /// (`SpendLimitTokenNotAllowed`), and so is a call whose token movement
    /// cannot be determined (`SpendLimitUnsupportedCall`) — including a call
    /// to this wallet contract, so a scoped key cannot add signers, rotate
    /// keys, change limits, or reach `execute`.
    ///
    /// A key with no limits at all is unrestricted.
    ///
    /// Pass `cap = 0` to block all spending of that token. Call
    /// `remove_key_spend_limit` to lift the restriction for that token, or
    /// `remove_all_key_spend_limits` to lift it for every token.
    ///
    /// A limited key cannot manage limits — not its own, not anyone else's.
    /// Set and remove limits from a signer that has none, which is the key
    /// that owns the wallet.
    ///
    /// Requires wallet owner authorization.
    pub fn set_key_spend_limit(env: Env, key_id: BytesN<65>, token: Address, cap: i128) {
        env.current_contract_address().require_auth();
        policies::spend_limit::set(&env, &key_id, &token, cap);
    }

    /// Remove the 24-hour spend limit for a signer key on one token.
    ///
    /// If it was that key's only limit, the key becomes unrestricted again.
    ///
    /// A limited key cannot remove limits — not its own, not anyone else's.
    /// Remove them from a signer that has none.
    ///
    /// Requires wallet owner authorization.
    pub fn remove_key_spend_limit(env: Env, key_id: BytesN<65>, token: Address) {
        env.current_contract_address().require_auth();
        policies::spend_limit::remove(&env, &key_id, &token);
    }

    /// Remove every spend limit for a signer key, making it unrestricted
    /// again.
    ///
    /// Requires wallet owner authorization.
    pub fn remove_all_key_spend_limits(env: Env, key_id: BytesN<65>) {
        env.current_contract_address().require_auth();
        policies::spend_limit::remove_all(&env, &key_id);
    }

    /// Get the current spend window record for a signer key on one token, if
    /// any.
    pub fn get_key_spend_limit(
        env: Env,
        key_id: BytesN<65>,
        token: Address,
    ) -> Option<policies::spend_limit::SpendWindow> {
        policies::spend_limit::get(&env, &key_id, &token)
    }

    /// The tokens a signer key has spend limits for.
    ///
    /// Empty means the key has no limits and is therefore unrestricted. A
    /// non-empty list means the key is scoped: it may move those tokens and
    /// nothing else.
    pub fn get_key_spend_limit_tokens(env: Env, key_id: BytesN<65>) -> Vec<Address> {
        policies::spend_limit::tokens(&env, &key_id)
    }

    /// Register a designated recovery key for this wallet.
    ///
    /// The recovery key is an Address (e.g. a cold-wallet account) that is
    /// authorized to initiate signer rotation via `request_recovery`.
    /// Requires current wallet signer authorization.
    pub fn set_recovery_key(env: Env, key: Address) {
        env.current_contract_address().require_auth();
        recovery::set_recovery_key(&env, &key);
    }

    /// Start a 7-day recovery cooldown to replace the active signer.
    ///
    /// Only the designated recovery key (set via `set_recovery_key`) may call
    /// this. After the 7-day timelock expires, anyone can call `finalize_recovery`
    /// to complete the rotation.
    ///
    /// # Errors
    /// * `NoRecoveryKeySet`          — no recovery key has been registered.
    /// * `RecoveryKeyRequestPending` — a recovery-key request is already in progress.
    /// * `GuardianRecoveryPending`   — a guardian recovery is in progress.
    pub fn request_recovery(env: Env, new_signer: BytesN<65>) -> Result<(), WalletError> {
        recovery::request_recovery(&env, new_signer)
    }

    /// Finalize a pending recovery request after the 7-day timelock has expired.
    ///
    /// Permissionless — anyone may call this once `ledger.timestamp > unlock_at`.
    ///
    /// # Errors
    /// * `RecoveryNotPending`      — no recovery is pending in either system.
    /// * `GuardianRecoveryPending` — the pending recovery is a guardian
    ///   recovery; complete it with `complete_recovery`.
    /// * `RecoveryTimelockActive`  — the 7-day cooldown has not yet elapsed.
    pub fn finalize_recovery(env: Env) -> Result<(), WalletError> {
        recovery::finalize_recovery(&env)
    }

    /// Cancel the pending recovery, whichever system started it.
    ///
    /// Only the current wallet signer (the contract itself) may cancel.
    /// This lets a wallet owner who still holds their key abort a recovery
    /// attempt before it is finalized. Identical to `cancel_recovery`: on
    /// success nothing is left pending in either system.
    ///
    /// # Errors
    /// * `RecoveryNotPending` — no recovery is pending in either system.
    pub fn cancel_recovery_request(env: Env) -> Result<(), WalletError> {
        env.current_contract_address().require_auth();
        recovery::cancel_recovery_request(&env)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{Env, Bytes, BytesN, symbol_short, Map, IntoVal, Val};
    use soroban_sdk::auth::{CustomAccountInterface, Context};
    use soroban_sdk::testutils::{Address as _, Ledger as _};

    trait CheckAuthTestHelper {
        fn __check_auth(&self, payload: &BytesN<32>, signature: &Val, contexts: &Vec<Context>);
        fn try___check_auth(&self, payload: &BytesN<32>, signature: &Val, contexts: &Vec<Context>) -> Result<(), Result<WalletError, soroban_sdk::InvokeError>>;
    }

    impl<'a> CheckAuthTestHelper for InvisibleWalletClient<'a> {
        fn __check_auth(&self, payload: &BytesN<32>, signature: &Val, contexts: &Vec<Context>) {
            self.env.try_invoke_contract_check_auth::<WalletError>(&self.address, payload, *signature, contexts).unwrap();
        }

        fn try___check_auth(&self, payload: &BytesN<32>, signature: &Val, contexts: &Vec<Context>) -> Result<(), Result<WalletError, soroban_sdk::InvokeError>> {
            self.env.try_invoke_contract_check_auth::<WalletError>(&self.address, payload, *signature, contexts)
        }
    }
    use sha2::{Sha256, Digest};
    use p256::ecdsa::{SigningKey, Signature as P256Sig, signature::hazmat::PrehashSigner};

    fn test_keypair() -> (SigningKey, [u8; 65]) {
        let signing_key = SigningKey::from_bytes(&[42u8; 32].into()).unwrap();
        let encoded = signing_key.verifying_key().to_encoded_point(false);
        let pub_bytes: [u8; 65] = encoded.as_bytes().try_into().unwrap();
        (signing_key, pub_bytes)
    }

    fn second_keypair() -> (SigningKey, [u8; 65]) {
        let signing_key = SigningKey::from_bytes(&[99u8; 32].into()).unwrap();
        let encoded = signing_key.verifying_key().to_encoded_point(false);
        let pub_bytes: [u8; 65] = encoded.as_bytes().try_into().unwrap();
        (signing_key, pub_bytes)
    }

    /// Build a minimal valid WebAuthn test fixture for a given payload and signing key.
    fn make_webauthn_fixture(
        signing_key: &SigningKey,
        payload: &[u8; 32],
        rp_id_raw: &[u8],
    ) -> ([u8; 37], [u8; 43], [u8; 64]) {
        let rp_id_hash: [u8; 32] = {
            let mut h = Sha256::new();
            h.update(rp_id_raw);
            h.finalize().into()
        };
        let mut auth_data = [0u8; 37];
        auth_data[..32].copy_from_slice(&rp_id_hash);
        // flags byte: User Present (0x01) + User Verified (0x04), as a real
        // `userVerification: 'required'` assertion reports. Set before the
        // signature is computed over auth_data below.
        auth_data[32] = 0x05;

        let challenge_b64 = crate::auth::base64url_encode_32(payload);

        let client_data_json_bytes = build_client_data_json_raw(&challenge_b64);

        let client_data_hash: [u8; 32] = {
            let mut h = Sha256::new();
            h.update(&client_data_json_bytes);
            h.finalize().into()
        };

        let message_hash: [u8; 32] = {
            let mut h = Sha256::new();
            h.update(auth_data);
            h.update(client_data_hash);
            h.finalize().into()
        };

        let sig: P256Sig = signing_key.sign_prehash(&message_hash).unwrap();
        let sig = sig.normalize_s().unwrap_or(sig);
        let sig_bytes: [u8; 64] = sig.to_bytes().into();

        (auth_data, challenge_b64, sig_bytes)
    }

    fn build_client_data_json_raw(challenge_b64: &[u8; 43]) -> alloc::vec::Vec<u8> {
        let prefix = b"{\"type\":\"webauthn.get\",\"challenge\":\"";
        let suffix = b"\",\"origin\":\"https://test.example\",\"crossOrigin\":false}";
        let mut out = alloc::vec::Vec::new();
        out.extend_from_slice(prefix);
        out.extend_from_slice(challenge_b64);
        out.extend_from_slice(suffix);
        out
    }

    fn build_client_data_json(env: &Env, challenge_b64: &[u8; 43]) -> Bytes {
        let raw = build_client_data_json_raw(challenge_b64);
        let mut cdj = Bytes::new(env);
        for &b in &raw { cdj.push_back(b); }
        cdj
    }

    fn bytes_from_str(env: &Env, s: &str) -> Bytes {
        let mut b = Bytes::new(env);
        for &byte in s.as_bytes() { b.push_back(byte); }
        b
    }

    // ── Init tests ────────────────────────────────────────────────────────────

    #[test]
    fn test_init_registers_signer() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        let (_, pub_bytes) = test_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");
        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);
    }

    #[test]
    fn test_init_twice_fails() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        let (_, pub_bytes) = test_keypair();
        let pub_key = BytesN::from_array(&env, &pub_bytes);
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");
        client.init(&pub_key, &rp_id, &soroban_sdk::vec![&env, origin.clone()]);
        assert_eq!(
            client.try_init(&pub_key, &rp_id, &soroban_sdk::vec![&env, origin.clone()]),
            Err(Ok(WalletError::AlreadyInitialized))
        );
    }

    // ── Multi-signer tests ────────────────────────────────────────────────────

    #[test]
    fn test_add_signer_returns_index() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, pub_bytes) = test_keypair();
        let (_, pub_bytes_2) = second_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        let index = client.add_signer(&BytesN::from_array(&env, &pub_bytes_2));
        assert_eq!(index, 1);

        assert!(client.has_signer(&BytesN::from_array(&env, &pub_bytes)));
        assert!(client.has_signer(&BytesN::from_array(&env, &pub_bytes_2)));
    }

    #[test]
    fn test_remove_signer() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, pub_bytes) = test_keypair();
        let (_, pub_bytes_2) = second_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);
        client.add_signer(&BytesN::from_array(&env, &pub_bytes_2));
        client.remove_signer(&0);

        assert!(!client.has_signer(&BytesN::from_array(&env, &pub_bytes)));
        assert!(client.has_signer(&BytesN::from_array(&env, &pub_bytes_2)));
    }

    #[test]
    fn test_reject_remove_last_signer() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, pub_bytes) = test_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        assert_eq!(
            client.try_remove_signer(&0),
            Err(Ok(WalletError::CannotRemoveLastSigner))
        );
    }

    #[test]
    fn test_remove_nonexistent_signer() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, pub_bytes) = test_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        let (_, pub_bytes_2) = second_keypair();
        client.add_signer(&BytesN::from_array(&env, &pub_bytes_2));

        assert_eq!(
            client.try_remove_signer(&99),
            Err(Ok(WalletError::SignerNotFound))
        );
    }

    // ── Rotate-signer tests ───────────────────────────────────────────────────

    fn third_keypair() -> (SigningKey, [u8; 65]) {
        let signing_key = SigningKey::from_bytes(&[7u8; 32].into()).unwrap();
        let encoded = signing_key.verifying_key().to_encoded_point(false);
        let pub_bytes: [u8; 65] = encoded.as_bytes().try_into().unwrap();
        (signing_key, pub_bytes)
    }

    #[test]
    fn test_rotate_signer_swaps_key_and_keeps_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, old_pub) = test_keypair();
        let (_, new_pub) = third_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        let old_key = BytesN::from_array(&env, &old_pub);
        let new_key = BytesN::from_array(&env, &new_pub);

        client.init(&old_key, &rp_id, &soroban_sdk::vec![&env, origin.clone()]);
        let count_before = client.get_signers().len();

        client.rotate_signer(&old_key, &new_key);

        // New key authorizes, old key rejected.
        assert!(client.has_signer(&new_key));
        assert!(!client.has_signer(&old_key));
        // Signer set size unchanged — the new key took the old key's slot.
        assert_eq!(client.get_signers().len(), count_before);
        // Wallet address (contract id) is untouched by the rotation.
        assert_eq!(client.address, contract_id);
    }

    #[test]
    fn test_rotate_signer_preserves_other_signers() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, first_pub)  = test_keypair();
        let (_, second_pub) = second_keypair();
        let (_, new_pub)    = third_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        let first_key  = BytesN::from_array(&env, &first_pub);
        let second_key = BytesN::from_array(&env, &second_pub);
        let new_key    = BytesN::from_array(&env, &new_pub);

        client.init(&first_key, &rp_id, &soroban_sdk::vec![&env, origin.clone()]);
        client.add_signer(&second_key);

        // Rotate only the first signer; the second must remain untouched.
        client.rotate_signer(&first_key, &new_key);

        assert!(client.has_signer(&new_key));
        assert!(!client.has_signer(&first_key));
        assert!(client.has_signer(&second_key));
        assert_eq!(client.get_signers().len(), 2);
    }

    #[test]
    fn test_rotate_signer_unknown_old_key_fails() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, old_pub) = test_keypair();
        let (_, other_pub) = second_keypair();
        let (_, new_pub) = third_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        client.init(&BytesN::from_array(&env, &old_pub), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        assert_eq!(
            client.try_rotate_signer(
                &BytesN::from_array(&env, &other_pub),
                &BytesN::from_array(&env, &new_pub),
            ),
            Err(Ok(WalletError::SignerNotFound))
        );
    }

    #[test]
    fn test_rotate_signer_to_existing_key_fails() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, first_pub)  = test_keypair();
        let (_, second_pub) = second_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        let first_key  = BytesN::from_array(&env, &first_pub);
        let second_key = BytesN::from_array(&env, &second_pub);

        client.init(&first_key, &rp_id, &soroban_sdk::vec![&env, origin.clone()]);
        client.add_signer(&second_key);

        // Rotating onto an already-registered key would create a duplicate.
        assert_eq!(
            client.try_rotate_signer(&first_key, &second_key),
            Err(Ok(WalletError::SignerAlreadyExists))
        );
    }

    #[test]
    fn test_rotate_signer_same_key_fails() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, pub_bytes) = test_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        let key = BytesN::from_array(&env, &pub_bytes);
        client.init(&key, &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        assert_eq!(
            client.try_rotate_signer(&key, &key),
            Err(Ok(WalletError::InvalidPublicKey))
        );
    }

    /// Rotation must be authorized by the current signer. Without any auth mocked,
    /// `current_contract_address().require_auth()` rejects the call.
    #[test]
    #[should_panic]
    fn test_rotate_signer_requires_current_signer_auth() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, old_pub) = test_keypair();
        let (_, new_pub) = third_keypair();
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://localhost:5173");

        let old_key = BytesN::from_array(&env, &old_pub);
        let new_key = BytesN::from_array(&env, &new_pub);

        // init does not require auth; the rotation below does.
        client.init(&old_key, &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        // No env.mock_all_auths() → require_auth() panics with "Unauthorized".
        client.rotate_signer(&old_key, &new_key);
    }

    // ── WebAuthn verification tests ───────────────────────────────────────────

    #[test]
    fn test_verify_webauthn_valid() {
        let env = Env::default();
        let (signing_key, pub_bytes) = test_keypair();
        let payload = [7u8; 32];

        let (auth_data_raw, challenge_b64, sig_bytes) =
            make_webauthn_fixture(&signing_key, &payload, b"localhost");

        let result = auth::verify_webauthn(
            &env,
            &BytesN::from_array(&env, &payload),
            BytesN::from_array(&env, &pub_bytes),
            Bytes::from_array(&env, &auth_data_raw),
            build_client_data_json(&env, &challenge_b64),
            BytesN::from_array(&env, &sig_bytes),
        );
        assert!(result.is_ok());
    }

    #[test]
    #[should_panic]
    fn test_verify_webauthn_wrong_key_fails() {
        let env = Env::default();
        let (signing_key, _) = test_keypair();
        let (_, pub_bytes_wrong) = second_keypair();
        let payload = [7u8; 32];

        let (auth_data_raw, challenge_b64, sig_bytes) =
            make_webauthn_fixture(&signing_key, &payload, b"localhost");

        auth::verify_webauthn(
            &env,
            &BytesN::from_array(&env, &payload),
            BytesN::from_array(&env, &pub_bytes_wrong),
            Bytes::from_array(&env, &auth_data_raw),
            build_client_data_json(&env, &challenge_b64),
            BytesN::from_array(&env, &sig_bytes),
        ).unwrap();
    }

    #[test]
    fn test_verify_webauthn_wrong_challenge_fails() {
        let env = Env::default();
        let (signing_key, pub_bytes) = test_keypair();
        let payload = [7u8; 32];

        let (auth_data_raw, challenge_b64, sig_bytes) =
            make_webauthn_fixture(&signing_key, &payload, b"localhost");

        let wrong_payload = [8u8; 32];

        let result = auth::verify_webauthn(
            &env,
            &BytesN::from_array(&env, &wrong_payload),
            BytesN::from_array(&env, &pub_bytes),
            Bytes::from_array(&env, &auth_data_raw),
            build_client_data_json(&env, &challenge_b64),
            BytesN::from_array(&env, &sig_bytes),
        );
        assert_eq!(result, Err(WalletError::InvalidChallenge));
    }

    #[test]
    #[should_panic]
    fn test_verify_webauthn_tampered_authdata_fails() {
        let env = Env::default();
        let (signing_key, pub_bytes) = test_keypair();
        let payload = [7u8; 32];

        let (_, challenge_b64, sig_bytes) =
            make_webauthn_fixture(&signing_key, &payload, b"localhost");

        let tampered_auth_data = [0xffu8; 37];

        auth::verify_webauthn(
            &env,
            &BytesN::from_array(&env, &payload),
            BytesN::from_array(&env, &pub_bytes),
            Bytes::from_array(&env, &tampered_auth_data),
            build_client_data_json(&env, &challenge_b64),
            BytesN::from_array(&env, &sig_bytes),
        ).unwrap();
    }

    // ── Domain binding tests ──────────────────────────────────────────────────

    #[test]
    fn test_rp_id_mismatch() {
        let env = Env::default();

        let rp_id_hash: [u8; 32] = {
            let mut h = Sha256::new();
            h.update(b"localhost");
            h.finalize().into()
        };
        let mut auth_data = [0u8; 37];
        auth_data[..32].copy_from_slice(&rp_id_hash);

        let stored_rp_id = bytes_from_str(&env, "veil.app");

        let auth_data_bytes = {
            let mut b = Bytes::new(&env);
            for &byte in &auth_data { b.push_back(byte); }
            b
        };

        let result = auth::verify_rp_id(&env, &stored_rp_id, &auth_data_bytes);
        assert_eq!(result, Err(WalletError::RpIdMismatch));
    }

    #[test]
    fn test_origin_mismatch() {
        let env = Env::default();

        let challenge_b64 = *b"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";
        let client_data_json = build_client_data_json(&env, &challenge_b64);

        let stored_origin = bytes_from_str(&env, "https://veil.app");

        let result = auth::verify_origin(&client_data_json, &stored_origin);
        assert_eq!(result, Err(WalletError::OriginMismatch));
    }

    #[test]
    fn test_rp_id_match() {
        let env = Env::default();

        let rp_id_hash: [u8; 32] = {
            let mut h = Sha256::new();
            h.update(b"localhost");
            h.finalize().into()
        };
        let mut auth_data = [0u8; 37];
        auth_data[..32].copy_from_slice(&rp_id_hash);

        let stored_rp_id = bytes_from_str(&env, "localhost");
        let auth_data_bytes = {
            let mut b = Bytes::new(&env);
            for &byte in &auth_data { b.push_back(byte); }
            b
        };

        let result = auth::verify_rp_id(&env, &stored_rp_id, &auth_data_bytes);
        assert!(result.is_ok());
    }

    #[test]
    fn test_origin_match() {
        let env = Env::default();

        let challenge_b64 = *b"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";
        let client_data_json = build_client_data_json(&env, &challenge_b64);

        let stored_origin = bytes_from_str(&env, "https://test.example");

        let result = auth::verify_origin(&client_data_json, &stored_origin);
        assert!(result.is_ok());
    }

    // ── Multi-key auth test ───────────────────────────────────────────────────

    #[test]
    fn test_multi_key_auth_second_signer_works() {
        let env = Env::default();
        let (_, pub_bytes_1) = test_keypair();
        let (signing_key_2, pub_bytes_2) = second_keypair();

        env.mock_all_auths();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://test.example");
        client.init(&BytesN::from_array(&env, &pub_bytes_1), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);
        client.add_signer(&BytesN::from_array(&env, &pub_bytes_2));

        let payload = [7u8; 32];
        let (auth_data_raw, challenge_b64, sig_bytes) =
            make_webauthn_fixture(&signing_key_2, &payload, b"localhost");

        let result = auth::verify_webauthn(
            &env,
            &BytesN::from_array(&env, &payload),
            BytesN::from_array(&env, &pub_bytes_2),
            Bytes::from_array(&env, &auth_data_raw),
            build_client_data_json(&env, &challenge_b64),
            BytesN::from_array(&env, &sig_bytes),
        );
        assert!(result.is_ok());

        assert!(client.has_signer(&BytesN::from_array(&env, &pub_bytes_2)));
    }

    // ── Nonce tests ──────────────────────────────────────────────────────────

    #[test]
    fn test_nonce_accepted_on_first_use() {
        let env = Env::default();
        let (signing_key, pub_bytes) = test_keypair();
        let payload = [7u8; 32];

        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://test.example");
        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        let (auth_data_raw, challenge_b64, sig_bytes) =
            make_webauthn_fixture(&signing_key, &payload, b"localhost");

        // First auth with nonce 0 should succeed
        let signature = Vec::<Val>::from_array(&env, [
            BytesN::from_array(&env, &pub_bytes).into_val(&env),
            Bytes::from_array(&env, &auth_data_raw).into_val(&env),
            build_client_data_json(&env, &challenge_b64).into_val(&env),
            BytesN::from_array(&env, &sig_bytes).into_val(&env),
            0u64.into_val(&env),
        ]).into_val(&env);

        client.__check_auth(&BytesN::from_array(&env, &payload), &signature, &soroban_sdk::Vec::new(&env));

        assert_eq!(client.get_nonce(), 1);
    }

    #[test]
    fn test_nonce_replay_rejected() {
        let env = Env::default();
        let (signing_key, pub_bytes) = test_keypair();
        let payload = [7u8; 32];

        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://test.example");
        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        let (auth_data_raw, challenge_b64, sig_bytes) =
            make_webauthn_fixture(&signing_key, &payload, b"localhost");

        let signature = Vec::<Val>::from_array(&env, [
            BytesN::from_array(&env, &pub_bytes).into_val(&env),
            Bytes::from_array(&env, &auth_data_raw).into_val(&env),
            build_client_data_json(&env, &challenge_b64).into_val(&env),
            BytesN::from_array(&env, &sig_bytes).into_val(&env),
            0u64.into_val(&env),
        ]).into_val(&env);

        client.__check_auth(&BytesN::from_array(&env, &payload), &signature, &soroban_sdk::Vec::new(&env));

        let result = client.try___check_auth(&BytesN::from_array(&env, &payload), &signature, &soroban_sdk::Vec::new(&env));
        assert_eq!(result, Err(Ok(WalletError::NonceMismatch)));
    }

    #[test]
    fn test_nonce_increments_correctly() {
        let env = Env::default();
        let (signing_key, pub_bytes) = test_keypair();
        let payload = [7u8; 32];

        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        let rp_id  = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://test.example");
        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        let (auth_data_raw, challenge_b64, sig_bytes) =
            make_webauthn_fixture(&signing_key, &payload, b"localhost");
        let signature_0 = Vec::<Val>::from_array(&env, [
            BytesN::from_array(&env, &pub_bytes).into_val(&env),
            Bytes::from_array(&env, &auth_data_raw).into_val(&env),
            build_client_data_json(&env, &challenge_b64).into_val(&env),
            BytesN::from_array(&env, &sig_bytes).into_val(&env),
            0u64.into_val(&env),
        ]).into_val(&env);
        client.__check_auth(&BytesN::from_array(&env, &payload), &signature_0, &soroban_sdk::Vec::new(&env));
        assert_eq!(client.get_nonce(), 1);

        let payload_2 = [8u8; 32];
        let (auth_data_raw_2, challenge_b64_2, sig_bytes_2) =
            make_webauthn_fixture(&signing_key, &payload_2, b"localhost");
        let signature_1 = Vec::<Val>::from_array(&env, [
            BytesN::from_array(&env, &pub_bytes).into_val(&env),
            Bytes::from_array(&env, &auth_data_raw_2).into_val(&env),
            build_client_data_json(&env, &challenge_b64_2).into_val(&env),
            BytesN::from_array(&env, &sig_bytes_2).into_val(&env),
            1u64.into_val(&env),
        ]).into_val(&env);
        client.__check_auth(&BytesN::from_array(&env, &payload_2), &signature_1, &soroban_sdk::Vec::new(&env));
        assert_eq!(client.get_nonce(), 2);
    }

    // ── Allowance tests ──────────────────────────────────────────────────────

    #[test]
    fn test_allowance_approve_and_spend() {
        let env = Env::default();
        let (_, pub_bytes) = test_keypair();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        
        let rp_id = bytes_from_str(&env, "localhost");
        let origin = bytes_from_str(&env, "https://test.example");
        client.init(&BytesN::from_array(&env, &pub_bytes), &rp_id, &soroban_sdk::vec![&env, origin.clone()]);

        let spender = Address::generate(&env);
        let token = Address::generate(&env);

        env.mock_all_auths();
        client.approve(&spender, &token, &500, &None);

        let allowance = client.get_allowance(&spender, &token).unwrap();
        assert_eq!(allowance.amount, 500);
        assert_eq!(allowance.expiry, None);

        let context = Context::Contract(soroban_sdk::auth::ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer"),
            args: Vec::from_array(&env, [
                contract_id.to_val(),
                Address::generate(&env).to_val(),
                200i128.into_val(&env),
            ]),
        });
        
        let contexts = Vec::from_array(&env, [context]);
        let signature = spender.to_val();

        client.__check_auth(&BytesN::from_array(&env, &[0; 32]), &signature, &contexts);

        let remaining = client.get_allowance(&spender, &token).unwrap();
        assert_eq!(remaining.amount, 300);
    }

    #[test]
    fn test_allowance_spend_over_limit() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        
        let (_, pub_bytes) = test_keypair();
        client.init(&BytesN::from_array(&env, &pub_bytes), &bytes_from_str(&env, "localhost"), &soroban_sdk::vec![&env, bytes_from_str(&env, "https://test.example")]);

        let spender = Address::generate(&env);
        let token = Address::generate(&env);

        env.mock_all_auths();
        client.approve(&spender, &token, &100, &None);

        let context = Context::Contract(soroban_sdk::auth::ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer"),
            args: Vec::from_array(&env, [
                contract_id.to_val(),
                Address::generate(&env).to_val(),
                150i128.into_val(&env),
            ]),
        });

        let signature = spender.to_val();
        let res = client.try___check_auth(&BytesN::from_array(&env, &[0; 32]), &signature, &Vec::from_array(&env, [context]));
        assert_eq!(res, Err(Ok(WalletError::InsufficientAllowance)));
    }

    #[test]
    fn test_allowance_expired() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        
        let (_, pub_bytes) = test_keypair();
        client.init(&BytesN::from_array(&env, &pub_bytes), &bytes_from_str(&env, "localhost"), &soroban_sdk::vec![&env, bytes_from_str(&env, "https://test.example")]);

        let spender = Address::generate(&env);
        let token = Address::generate(&env);

        env.mock_all_auths();
        env.ledger().set_timestamp(1000);
        
        client.approve(&spender, &token, &500, &Some(500));

        let context = Context::Contract(soroban_sdk::auth::ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer"),
            args: Vec::from_array(&env, [
                contract_id.to_val(),
                Address::generate(&env).to_val(),
                100i128.into_val(&env),
            ]),
        });

        let signature = spender.to_val();
        let res = client.try___check_auth(&BytesN::from_array(&env, &[0; 32]), &signature, &Vec::from_array(&env, [context]));
        assert_eq!(res, Err(Ok(WalletError::AllowanceExpired)));
    }

    #[test]
    fn test_allowance_exact_boundary() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        
        let (_, pub_bytes) = test_keypair();
        client.init(&BytesN::from_array(&env, &pub_bytes), &bytes_from_str(&env, "localhost"), &soroban_sdk::vec![&env, bytes_from_str(&env, "https://test.example")]);

        let spender = Address::generate(&env);
        let token = Address::generate(&env);

        env.mock_all_auths();
        client.approve(&spender, &token, &100, &None);

        let context = Context::Contract(soroban_sdk::auth::ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer"),
            args: Vec::from_array(&env, [
                contract_id.to_val(),
                Address::generate(&env).to_val(),
                100i128.into_val(&env),
            ]),
        });

        let signature = spender.to_val();
        client.__check_auth(&BytesN::from_array(&env, &[0; 32]), &signature, &Vec::from_array(&env, [context]));

        let remaining = client.get_allowance(&spender, &token).unwrap();
        assert_eq!(remaining.amount, 0);
    }

    #[test]
    fn test_allowance_overwrite() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);
        
        let (_, pub_bytes) = test_keypair();
        client.init(&BytesN::from_array(&env, &pub_bytes), &bytes_from_str(&env, "localhost"), &soroban_sdk::vec![&env, bytes_from_str(&env, "https://test.example")]);

        let spender = Address::generate(&env);
        let token = Address::generate(&env);

        env.mock_all_auths();
        client.approve(&spender, &token, &100, &None);
        client.approve(&spender, &token, &300, &None);

        let remaining = client.get_allowance(&spender, &token).unwrap();
        assert_eq!(remaining.amount, 300);
    }

    #[test]
    fn test_allowance_zero_amount_revokes() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, pub_bytes) = test_keypair();
        client.init(&BytesN::from_array(&env, &pub_bytes), &bytes_from_str(&env, "localhost"), &soroban_sdk::vec![&env, bytes_from_str(&env, "https://test.example")]);

        let spender = Address::generate(&env);
        let token = Address::generate(&env);

        env.mock_all_auths();
        client.approve(&spender, &token, &500, &None);
        let before = client.get_allowance(&spender, &token).unwrap();
        assert_eq!(before.amount, 500);

        client.approve(&spender, &token, &0, &None);
        assert_eq!(client.get_allowance(&spender, &token), None);

        let context = Context::Contract(soroban_sdk::auth::ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer"),
            args: Vec::from_array(&env, [
                contract_id.to_val(),
                Address::generate(&env).to_val(),
                100i128.into_val(&env),
            ]),
        });

        let signature = spender.to_val();
        let res = client.try___check_auth(&BytesN::from_array(&env, &[0; 32]), &signature, &Vec::from_array(&env, [context]));
        assert_eq!(res, Err(Ok(WalletError::InsufficientAllowance)));
    }

    #[test]
    fn test_revoke_allowance_removes_allowance() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, pub_bytes) = test_keypair();
        client.init(&BytesN::from_array(&env, &pub_bytes), &bytes_from_str(&env, "localhost"), &soroban_sdk::vec![&env, bytes_from_str(&env, "https://test.example")]);

        let spender = Address::generate(&env);
        let token = Address::generate(&env);

        env.mock_all_auths();
        client.approve(&spender, &token, &500, &None);
        let before = client.get_allowance(&spender, &token).unwrap();
        assert_eq!(before.amount, 500);

        client.revoke_allowance(&spender, &token);
        assert_eq!(client.get_allowance(&spender, &token), None);

        let context = Context::Contract(soroban_sdk::auth::ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer"),
            args: Vec::from_array(&env, [
                contract_id.to_val(),
                Address::generate(&env).to_val(),
                100i128.into_val(&env),
            ]),
        });

        let signature = spender.to_val();
        let res = client.try___check_auth(&BytesN::from_array(&env, &[0; 32]), &signature, &Vec::from_array(&env, [context]));
        assert_eq!(res, Err(Ok(WalletError::InsufficientAllowance)));
    }

    #[test]
    fn test_allowance_after_revoke_rejected() {
        let env = Env::default();
        let contract_id = env.register_contract(None, InvisibleWallet);
        let client = InvisibleWalletClient::new(&env, &contract_id);

        let (_, pub_bytes) = test_keypair();
        client.init(&BytesN::from_array(&env, &pub_bytes), &bytes_from_str(&env, "localhost"), &soroban_sdk::vec![&env, bytes_from_str(&env, "https://test.example")]);

        let spender = Address::generate(&env);
        let token = Address::generate(&env);

        env.mock_all_auths();

        // No allowance ever granted — rejected.
        let context = Context::Contract(soroban_sdk::auth::ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer"),
            args: Vec::from_array(&env, [
                contract_id.to_val(),
                Address::generate(&env).to_val(),
                100i128.into_val(&env),
            ]),
        });

        let signature = spender.to_val();
        let res = client.try___check_auth(&BytesN::from_array(&env, &[0; 32]), &signature, &Vec::from_array(&env, [context]));
        assert_eq!(res, Err(Ok(WalletError::InsufficientAllowance)));
    }

    // ── Multi-origin tests (#1003) ───────────────────────────────────────────

    const WEB_ORIGIN: &str = "https://app.useveilapp.xyz";
    const ANDROID_ORIGIN: &str =
        "android:apk-key-hash:D9qli1VVzfL7b5X0pddQcUG1tB6298g7VBbxvJkJV0Q";
    const APP_RP_ID: &str = "app.useveilapp.xyz";

    /// A signature from `signing_key` over `payload`, as made on `origin`.
    fn assertion_from(env: &Env, origin: &str, payload: &[u8; 32], nonce: u64) -> Val {
        let (signing_key, pub_bytes) = test_keypair();
        let mut auth_data = [0u8; 37];
        auth_data[..32].copy_from_slice(&Sha256::digest(APP_RP_ID.as_bytes()));
        auth_data[32] = 0x05;

        let mut cdj = alloc::vec::Vec::new();
        cdj.extend_from_slice(b"{\"type\":\"webauthn.get\",\"challenge\":\"");
        cdj.extend_from_slice(&crate::auth::base64url_encode_32(payload));
        cdj.extend_from_slice(b"\",\"origin\":\"");
        cdj.extend_from_slice(origin.as_bytes());
        cdj.extend_from_slice(b"\",\"crossOrigin\":false}");

        let mut h = Sha256::new();
        h.update(auth_data);
        h.update(Sha256::digest(&cdj));
        let message_hash: [u8; 32] = h.finalize().into();
        let sig: P256Sig = signing_key.sign_prehash(&message_hash).unwrap();
        let sig: [u8; 64] = sig.normalize_s().unwrap_or(sig).to_bytes().into();

        Vec::<Val>::from_array(env, [
            BytesN::from_array(env, &pub_bytes).into_val(env),
            Bytes::from_array(env, &auth_data).into_val(env),
            Bytes::from_slice(env, &cdj).into_val(env),
            BytesN::from_array(env, &sig).into_val(env),
            nonce.into_val(env),
        ])
        .into_val(env)
    }

    fn web_and_android_wallet(env: &Env) -> InvisibleWalletClient<'_> {
        let client = InvisibleWalletClient::new(env, &env.register_contract(None, InvisibleWallet));
        let (_, pub_bytes) = test_keypair();
        client.init(
            &BytesN::from_array(env, &pub_bytes),
            &bytes_from_str(env, APP_RP_ID),
            &soroban_sdk::vec![
                env,
                bytes_from_str(env, WEB_ORIGIN),
                bytes_from_str(env, ANDROID_ORIGIN)
            ],
        );
        client
    }

    #[test]
    fn test_one_passkey_signs_from_web_and_android() {
        let env = Env::default();
        let client = web_and_android_wallet(&env);
        let payload = [7u8; 32];
        let no_contexts = soroban_sdk::Vec::new(&env);

        for (nonce, origin) in [WEB_ORIGIN, ANDROID_ORIGIN, WEB_ORIGIN].iter().enumerate() {
            let signature = assertion_from(&env, origin, &payload, nonce as u64);
            client.__check_auth(&BytesN::from_array(&env, &payload), &signature, &no_contexts);
        }

        assert_eq!(client.get_nonce(), 3);
    }

    #[test]
    fn test_origin_outside_the_list_is_refused() {
        let env = Env::default();
        let client = web_and_android_wallet(&env);
        let payload = [7u8; 32];
        let no_contexts = soroban_sdk::Vec::new(&env);

        for origin in [
            "https://evil.example",
            // Shares a prefix with a listed origin, in both directions.
            "https://app.useveilapp.xyz.evil.example",
            "https://app.useveilapp.xy",
            "android:apk-key-hash:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            "",
        ] {
            let signature = assertion_from(&env, origin, &payload, 0);
            assert_eq!(
                client.try___check_auth(&BytesN::from_array(&env, &payload), &signature, &no_contexts),
                Err(Ok(WalletError::OriginMismatch))
            );
        }

        assert_eq!(client.get_nonce(), 0);
    }

    #[test]
    fn test_init_refuses_unusable_origin_lists() {
        let env = Env::default();
        let (_, pub_bytes) = test_keypair();
        let key = BytesN::from_array(&env, &pub_bytes);
        let rp_id = bytes_from_str(&env, APP_RP_ID);
        let one = bytes_from_str(&env, WEB_ORIGIN);

        let none: soroban_sdk::Vec<Bytes> = soroban_sdk::Vec::new(&env);
        let with_empty = soroban_sdk::vec![&env, one.clone(), Bytes::new(&env)];
        let mut too_many = soroban_sdk::Vec::new(&env);
        for _ in 0..MAX_ORIGINS + 1 {
            too_many.push_back(one.clone());
        }

        for origins in [none, with_empty, too_many] {
            let client =
                InvisibleWalletClient::new(&env, &env.register_contract(None, InvisibleWallet));
            assert_eq!(
                client.try_init(&key, &rp_id, &origins),
                Err(Ok(WalletError::InvalidOrigins))
            );
            // A refused init leaves the wallet able to be initialised.
            client.init(&key, &rp_id, &soroban_sdk::vec![&env, one.clone()]);
        }
    }
}
