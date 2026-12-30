#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env,
};

/// Longest delay a vault may be configured with: 30 days.
///
/// Without a cap a misconfigured (or maliciously configured) vault could
/// lock queued funds for an effectively unbounded period. 30 days keeps a
/// monthly vault possible while bounding how long a queued withdrawal can
/// reserve balance before it must become executable.
pub const MAX_DELAY_SECONDS: u64 = 30 * 24 * 60 * 60;

/// How long a withdrawal stays executable after `unlock_at`: 7 days,
/// matching the longest timelock elsewhere in this repo (the invisible
/// wallet's 7-day recovery-key delay). After `expires_at` the withdrawal
/// can no longer be executed; it can only be cancelled by the owner or
/// expired permissionlessly, either of which releases the reservation.
pub const EXECUTION_WINDOW_SECONDS: u64 = 7 * 24 * 60 * 60;

/// Ledgers close roughly every 5 seconds, so 17_280 ledgers is about a day
/// (the same conversion the factory and veil-names TTL policies use).
const LEDGERS_PER_DAY: u32 = 17_280;

/// TTL policy for the instance entry and each withdrawal entry.
///
/// The factory / veil-names convention is extend-to ~30 days whenever fewer
/// than ~29 remain. The vault needs slightly more: a withdrawal queued with
/// the maximum delay is pending for 30 days and then executable for 7 more,
/// so an entry nobody touches after queueing must outlive 37 days or it
/// would be archived before its execution window closes. Extend to 38 days
/// (the full lifecycle plus a day of buffer), re-extending whenever fewer
/// than 37 days remain, on every read and write that touches the entry.
pub const TTL_EXTEND_TO: u32 = 38 * LEDGERS_PER_DAY;
pub const TTL_THRESHOLD: u32 = TTL_EXTEND_TO - LEDGERS_PER_DAY;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    pub owner: Address,
    pub token: Address,
    pub delay_seconds: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawal {
    pub id: u64,
    pub to: Address,
    pub amount: i128,
    pub queued_at: u64,
    pub unlock_at: u64,
    /// Last timestamp at which execution is allowed:
    /// `unlock_at + EXECUTION_WINDOW_SECONDS` (inclusive).
    pub expires_at: u64,
    pub cancelled: bool,
    pub executed: bool,
    pub expired: bool,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config,
    WithdrawalCount,
    ReservedAmount,
    Withdrawal(u64),
}

// Error codes are stable for clients that match on them. Codes 1
// (AlreadyInitialized) and 6 (WithdrawalNotPending) were retired when
// `initialize` was replaced by the constructor and the undifferentiated
// not-pending error was split per terminal state; they are not reused.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    NotInitialized = 2,
    /// Delay was zero or above `MAX_DELAY_SECONDS`.
    InvalidDelay = 3,
    InvalidAmount = 4,
    WithdrawalNotFound = 5,
    TimelockActive = 7,
    InsufficientAvailableBalance = 8,
    ArithmeticOverflow = 9,
    WithdrawalCancelled = 10,
    WithdrawalAlreadyExecuted = 11,
    /// The execution window has closed (or the withdrawal was already
    /// expired), so it can no longer be executed. The owner can still
    /// cancel it until somebody expires it.
    WithdrawalExpired = 12,
    /// `expire_withdrawal` was called while the execution window is
    /// still open.
    WithdrawalNotExpired = 13,
}

#[contract]
pub struct VaultContract;

#[contractimpl]
impl VaultContract {
    /// Contract constructor. Runs atomically as part of the deploy
    /// transaction, so owner, token and delay are fixed the instant the
    /// vault exists — there is no separate `initialize` call for anyone
    /// to front-run. An invalid delay fails the deployment itself.
    ///
    /// Like the factory constructor, this does not require the owner's
    /// auth: the deployer chooses the owner in the same transaction that
    /// creates the vault, so nobody can race in a different config.
    pub fn __constructor(
        env: Env,
        owner: Address,
        token: Address,
        delay_seconds: u64,
    ) -> Result<(), VaultError> {
        if delay_seconds == 0 || delay_seconds > MAX_DELAY_SECONDS {
            return Err(VaultError::InvalidDelay);
        }

        let config = VaultConfig {
            owner,
            token,
            delay_seconds,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage()
            .instance()
            .set(&DataKey::WithdrawalCount, &0u64);
        env.storage()
            .instance()
            .set(&DataKey::ReservedAmount, &0i128);
        Self::extend_instance_ttl(&env);

        env.events()
            .publish((symbol_short!("vault"), symbol_short!("init")), config);

        Ok(())
    }

    pub fn queue_withdrawal(env: Env, to: Address, amount: i128) -> Result<u64, VaultError> {
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }

        let config = Self::load_config(&env)?;
        config.owner.require_auth();

        let vault_address = env.current_contract_address();
        let balance = token::Client::new(&env, &config.token).balance(&vault_address);
        let reserved = Self::reserved_amount(&env);
        let available = balance
            .checked_sub(reserved)
            .ok_or(VaultError::ArithmeticOverflow)?;
        if amount > available {
            return Err(VaultError::InsufficientAvailableBalance);
        }

        let id = Self::withdrawal_count(&env)
            .checked_add(1)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let queued_at = env.ledger().timestamp();
        let unlock_at = queued_at
            .checked_add(config.delay_seconds)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let expires_at = unlock_at
            .checked_add(EXECUTION_WINDOW_SECONDS)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let new_reserved = reserved
            .checked_add(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        let withdrawal = Withdrawal {
            id,
            to: to.clone(),
            amount,
            queued_at,
            unlock_at,
            expires_at,
            cancelled: false,
            executed: false,
            expired: false,
        };

        Self::save_withdrawal(&env, &withdrawal);
        env.storage().instance().set(&DataKey::WithdrawalCount, &id);
        env.storage()
            .instance()
            .set(&DataKey::ReservedAmount, &new_reserved);
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("vault"), symbol_short!("queue")),
            (id, to, amount, unlock_at),
        );

        Ok(id)
    }

    pub fn cancel_withdrawal(env: Env, withdrawal_id: u64) -> Result<(), VaultError> {
        let config = Self::load_config(&env)?;
        config.owner.require_auth();

        let mut withdrawal = Self::load_withdrawal(&env, withdrawal_id)?;
        Self::ensure_pending(&withdrawal)?;

        withdrawal.cancelled = true;
        let new_reserved = Self::reserved_amount(&env)
            .checked_sub(withdrawal.amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        Self::save_withdrawal(&env, &withdrawal);
        env.storage()
            .instance()
            .set(&DataKey::ReservedAmount, &new_reserved);
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("vault"), symbol_short!("cancel")),
            withdrawal_id,
        );

        Ok(())
    }

    pub fn execute_withdrawal(env: Env, withdrawal_id: u64) -> Result<(), VaultError> {
        let config = Self::load_config(&env)?;
        let mut withdrawal = Self::load_withdrawal(&env, withdrawal_id)?;
        Self::ensure_pending(&withdrawal)?;
        let now = env.ledger().timestamp();
        if now < withdrawal.unlock_at {
            return Err(VaultError::TimelockActive);
        }
        if now > withdrawal.expires_at {
            return Err(VaultError::WithdrawalExpired);
        }

        withdrawal.executed = true;
        let new_reserved = Self::reserved_amount(&env)
            .checked_sub(withdrawal.amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        // Persist finalization before the external token call. Soroban rolls
        // these writes back if the transfer fails.
        Self::save_withdrawal(&env, &withdrawal);
        env.storage()
            .instance()
            .set(&DataKey::ReservedAmount, &new_reserved);
        Self::extend_instance_ttl(&env);

        token::Client::new(&env, &config.token).transfer(
            &env.current_contract_address(),
            &withdrawal.to,
            &withdrawal.amount,
        );

        env.events().publish(
            (symbol_short!("vault"), symbol_short!("execute")),
            (withdrawal_id, withdrawal.to, withdrawal.amount),
        );

        Ok(())
    }

    /// Release the reservation of a withdrawal whose execution window has
    /// closed. Permissionless, like execution: it cannot redirect funds,
    /// it only stops a stale withdrawal from reserving balance forever if
    /// the owner never cancels it. The owner may still cancel a pending
    /// withdrawal after `expires_at` instead, as long as nobody has
    /// expired it first.
    pub fn expire_withdrawal(env: Env, withdrawal_id: u64) -> Result<(), VaultError> {
        Self::load_config(&env)?;
        let mut withdrawal = Self::load_withdrawal(&env, withdrawal_id)?;
        Self::ensure_pending(&withdrawal)?;
        if env.ledger().timestamp() <= withdrawal.expires_at {
            return Err(VaultError::WithdrawalNotExpired);
        }

        withdrawal.expired = true;
        let new_reserved = Self::reserved_amount(&env)
            .checked_sub(withdrawal.amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        Self::save_withdrawal(&env, &withdrawal);
        env.storage()
            .instance()
            .set(&DataKey::ReservedAmount, &new_reserved);
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("vault"), symbol_short!("expire")),
            withdrawal_id,
        );

        Ok(())
    }

    pub fn get_config(env: Env) -> Result<VaultConfig, VaultError> {
        Self::load_config(&env)
    }

    pub fn get_withdrawal(env: Env, withdrawal_id: u64) -> Result<Withdrawal, VaultError> {
        Self::load_withdrawal(&env, withdrawal_id)
    }

    pub fn get_withdrawal_count(env: Env) -> u64 {
        Self::extend_instance_ttl(&env);
        Self::withdrawal_count(&env)
    }

    pub fn get_reserved_amount(env: Env) -> i128 {
        Self::extend_instance_ttl(&env);
        Self::reserved_amount(&env)
    }

    pub fn get_available_balance(env: Env) -> Result<i128, VaultError> {
        let config = Self::load_config(&env)?;
        let balance =
            token::Client::new(&env, &config.token).balance(&env.current_contract_address());
        balance
            .checked_sub(Self::reserved_amount(&env))
            .ok_or(VaultError::ArithmeticOverflow)
    }

    /// Distinct error per terminal state, so clients can tell a cancelled
    /// withdrawal from one that already paid out or expired.
    fn ensure_pending(withdrawal: &Withdrawal) -> Result<(), VaultError> {
        if withdrawal.cancelled {
            return Err(VaultError::WithdrawalCancelled);
        }
        if withdrawal.executed {
            return Err(VaultError::WithdrawalAlreadyExecuted);
        }
        if withdrawal.expired {
            return Err(VaultError::WithdrawalExpired);
        }
        Ok(())
    }

    fn extend_instance_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    fn save_withdrawal(env: &Env, withdrawal: &Withdrawal) {
        let key = DataKey::Withdrawal(withdrawal.id);
        env.storage().persistent().set(&key, withdrawal);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    fn load_config(env: &Env) -> Result<VaultConfig, VaultError> {
        let config: VaultConfig = env
            .storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(VaultError::NotInitialized)?;
        Self::extend_instance_ttl(env);
        Ok(config)
    }

    fn load_withdrawal(env: &Env, withdrawal_id: u64) -> Result<Withdrawal, VaultError> {
        let key = DataKey::Withdrawal(withdrawal_id);
        let withdrawal: Withdrawal = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::WithdrawalNotFound)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(withdrawal)
    }

    fn withdrawal_count(env: &Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::WithdrawalCount)
            .unwrap_or(0)
    }

    fn reserved_amount(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::ReservedAmount)
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        testutils::{
            storage::{Instance as _, Persistent as _},
            Address as _, Ledger as _,
        },
        token, Address, Env,
    };

    const DELAY_SECONDS: u64 = 86_400;

    struct TestContext {
        env: Env,
        contract_id: Address,
        owner: Address,
        recipient: Address,
        token_address: Address,
    }

    impl TestContext {
        fn client(&self) -> VaultContractClient<'_> {
            VaultContractClient::new(&self.env, &self.contract_id)
        }

        fn token_client(&self) -> token::Client<'_> {
            token::Client::new(&self.env, &self.token_address)
        }

        fn warp(&self, timestamp: u64) {
            self.env
                .ledger()
                .with_mut(|ledger| ledger.timestamp = timestamp);
        }
    }

    fn setup(balance: i128) -> TestContext {
        setup_with_delay(balance, DELAY_SECONDS)
    }

    fn setup_with_delay(balance: i128, delay_seconds: u64) -> TestContext {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|ledger| ledger.timestamp = 1_000);

        let owner = Address::generate(&env);
        let recipient = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token_address = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();

        // Config is fixed atomically at deploy time via the constructor;
        // there is no separate initialize call to front-run.
        let contract_id = env.register(
            VaultContract,
            (owner.clone(), token_address.clone(), delay_seconds),
        );

        token::StellarAssetClient::new(&env, &token_address).mint(&contract_id, &balance);

        TestContext {
            env,
            contract_id,
            owner,
            recipient,
            token_address,
        }
    }

    #[test]
    fn constructor_sets_config_atomically() {
        let ctx = setup(500);
        let client = ctx.client();

        let config = client.get_config();
        assert_eq!(config.owner, ctx.owner);
        assert_eq!(config.token, ctx.token_address);
        assert_eq!(config.delay_seconds, DELAY_SECONDS);
        assert_eq!(client.get_withdrawal_count(), 0);
        assert_eq!(client.get_reserved_amount(), 0);
        assert_eq!(client.get_available_balance(), 500);
    }

    #[test]
    #[should_panic]
    fn constructor_rejects_zero_delay() {
        setup_with_delay(0, 0);
    }

    #[test]
    #[should_panic]
    fn constructor_rejects_delay_above_maximum() {
        setup_with_delay(0, MAX_DELAY_SECONDS + 1);
    }

    #[test]
    fn constructor_accepts_maximum_delay() {
        let ctx = setup_with_delay(1_000, MAX_DELAY_SECONDS);
        let client = ctx.client();

        let id = client.queue_withdrawal(&ctx.recipient, &100);
        let withdrawal = client.get_withdrawal(&id);
        assert_eq!(withdrawal.unlock_at, 1_000 + MAX_DELAY_SECONDS);
        assert_eq!(
            withdrawal.expires_at,
            1_000 + MAX_DELAY_SECONDS + EXECUTION_WINDOW_SECONDS
        );
    }

    #[test]
    fn queue_enforces_timelock_then_executes() {
        let ctx = setup(1_000);
        let client = ctx.client();
        let token_client = ctx.token_client();

        let id = client.queue_withdrawal(&ctx.recipient, &250);
        let withdrawal = client.get_withdrawal(&id);
        assert_eq!(id, 1);
        assert_eq!(withdrawal.queued_at, 1_000);
        assert_eq!(withdrawal.unlock_at, 1_000 + DELAY_SECONDS);
        assert_eq!(
            withdrawal.expires_at,
            withdrawal.unlock_at + EXECUTION_WINDOW_SECONDS
        );
        assert_eq!(client.get_reserved_amount(), 250);
        assert_eq!(client.get_available_balance(), 750);

        assert_eq!(
            client.try_execute_withdrawal(&id),
            Err(Ok(VaultError::TimelockActive))
        );
        assert_eq!(token_client.balance(&ctx.recipient), 0);
        assert_eq!(token_client.balance(&ctx.contract_id), 1_000);

        ctx.warp(withdrawal.unlock_at);
        client.execute_withdrawal(&id);

        let executed = client.get_withdrawal(&id);
        assert!(executed.executed);
        assert!(!executed.cancelled);
        assert!(!executed.expired);
        assert_eq!(client.get_reserved_amount(), 0);
        assert_eq!(token_client.balance(&ctx.recipient), 250);
        assert_eq!(token_client.balance(&ctx.contract_id), 750);
    }

    #[test]
    fn execution_window_closes_after_expires_at() {
        let ctx = setup(1_000);
        let client = ctx.client();
        let token_client = ctx.token_client();

        // Executable at exactly expires_at (inclusive boundary).
        let in_window_id = client.queue_withdrawal(&ctx.recipient, &200);
        let in_window = client.get_withdrawal(&in_window_id);
        ctx.warp(in_window.expires_at);
        client.execute_withdrawal(&in_window_id);
        assert_eq!(token_client.balance(&ctx.recipient), 200);

        // One second past expires_at execution is rejected as expired,
        // funds stay in the vault and the reservation is still held.
        let stale_id = client.queue_withdrawal(&ctx.recipient, &300);
        let stale = client.get_withdrawal(&stale_id);
        assert_eq!(
            client.try_expire_withdrawal(&stale_id),
            Err(Ok(VaultError::WithdrawalNotExpired))
        );
        ctx.warp(stale.expires_at + 1);
        assert_eq!(
            client.try_execute_withdrawal(&stale_id),
            Err(Ok(VaultError::WithdrawalExpired))
        );
        assert_eq!(token_client.balance(&ctx.recipient), 200);
        assert_eq!(token_client.balance(&ctx.contract_id), 800);
        assert_eq!(client.get_reserved_amount(), 300);
        assert_eq!(client.get_available_balance(), 500);

        // Anyone can expire it to release the reservation; afterwards it
        // is terminally expired for execute, cancel and expire alike.
        client.expire_withdrawal(&stale_id);
        let expired = client.get_withdrawal(&stale_id);
        assert!(expired.expired);
        assert!(!expired.executed);
        assert!(!expired.cancelled);
        assert_eq!(client.get_reserved_amount(), 0);
        assert_eq!(client.get_available_balance(), 800);
        assert_eq!(
            client.try_execute_withdrawal(&stale_id),
            Err(Ok(VaultError::WithdrawalExpired))
        );
        assert_eq!(
            client.try_cancel_withdrawal(&stale_id),
            Err(Ok(VaultError::WithdrawalExpired))
        );
        assert_eq!(
            client.try_expire_withdrawal(&stale_id),
            Err(Ok(VaultError::WithdrawalExpired))
        );
        assert_eq!(token_client.balance(&ctx.recipient), 200);
    }

    #[test]
    fn owner_can_cancel_after_execution_window_closes() {
        let ctx = setup(1_000);
        let client = ctx.client();

        let id = client.queue_withdrawal(&ctx.recipient, &400);
        let withdrawal = client.get_withdrawal(&id);
        ctx.warp(withdrawal.expires_at + 1);

        client.cancel_withdrawal(&id);
        assert!(client.get_withdrawal(&id).cancelled);
        assert_eq!(client.get_reserved_amount(), 0);
        assert_eq!(client.get_available_balance(), 1_000);
    }

    #[test]
    fn owner_can_cancel_pending_withdrawal() {
        let ctx = setup(1_000);
        let client = ctx.client();
        let token_client = ctx.token_client();

        let id = client.queue_withdrawal(&ctx.recipient, &400);
        client.cancel_withdrawal(&id);

        let cancelled = client.get_withdrawal(&id);
        assert!(cancelled.cancelled);
        assert!(!cancelled.executed);
        assert_eq!(client.get_reserved_amount(), 0);
        assert_eq!(client.get_available_balance(), 1_000);

        ctx.warp(cancelled.unlock_at + 1);
        assert_eq!(
            client.try_execute_withdrawal(&id),
            Err(Ok(VaultError::WithdrawalCancelled))
        );
        assert_eq!(token_client.balance(&ctx.recipient), 0);
        assert_eq!(token_client.balance(&ctx.contract_id), 1_000);
    }

    #[test]
    fn finalized_withdrawals_cannot_be_replayed() {
        let ctx = setup(1_000);
        let client = ctx.client();
        let token_client = ctx.token_client();

        let executed_id = client.queue_withdrawal(&ctx.recipient, &200);
        ctx.warp(1_000 + DELAY_SECONDS);
        client.execute_withdrawal(&executed_id);

        // Already-executed is reported distinctly from cancelled.
        assert_eq!(
            client.try_execute_withdrawal(&executed_id),
            Err(Ok(VaultError::WithdrawalAlreadyExecuted))
        );
        assert_eq!(
            client.try_cancel_withdrawal(&executed_id),
            Err(Ok(VaultError::WithdrawalAlreadyExecuted))
        );
        assert_eq!(
            client.try_expire_withdrawal(&executed_id),
            Err(Ok(VaultError::WithdrawalAlreadyExecuted))
        );
        assert_eq!(token_client.balance(&ctx.recipient), 200);

        let cancelled_id = client.queue_withdrawal(&ctx.recipient, &100);
        client.cancel_withdrawal(&cancelled_id);
        assert_eq!(
            client.try_cancel_withdrawal(&cancelled_id),
            Err(Ok(VaultError::WithdrawalCancelled))
        );
        assert_eq!(
            client.try_execute_withdrawal(&cancelled_id),
            Err(Ok(VaultError::WithdrawalCancelled))
        );
        assert_eq!(
            client.try_expire_withdrawal(&cancelled_id),
            Err(Ok(VaultError::WithdrawalCancelled))
        );
        assert_eq!(token_client.balance(&ctx.recipient), 200);
    }

    #[test]
    fn queue_cannot_overcommit_vault_balance() {
        let ctx = setup(500);
        let client = ctx.client();

        client.queue_withdrawal(&ctx.recipient, &400);
        assert_eq!(
            client.try_queue_withdrawal(&ctx.owner, &101),
            Err(Ok(VaultError::InsufficientAvailableBalance))
        );
        assert_eq!(client.get_reserved_amount(), 400);
        assert_eq!(client.get_available_balance(), 100);
    }

    #[test]
    fn amount_validation() {
        let ctx = setup(500);
        let client = ctx.client();

        assert_eq!(
            client.try_queue_withdrawal(&ctx.recipient, &0),
            Err(Ok(VaultError::InvalidAmount))
        );
        assert_eq!(
            client.try_queue_withdrawal(&ctx.recipient, &-1),
            Err(Ok(VaultError::InvalidAmount))
        );
    }

    #[test]
    fn ttl_extended_for_instance_and_withdrawal() {
        let ctx = setup(1_000);
        let client = ctx.client();

        // The constructor extends the instance entry.
        ctx.env.as_contract(&ctx.contract_id, || {
            assert_eq!(ctx.env.storage().instance().get_ttl(), TTL_EXTEND_TO);
        });

        let id = client.queue_withdrawal(&ctx.recipient, &100);
        ctx.env.as_contract(&ctx.contract_id, || {
            assert_eq!(
                ctx.env
                    .storage()
                    .persistent()
                    .get_ttl(&DataKey::Withdrawal(id)),
                TTL_EXTEND_TO
            );
            assert_eq!(ctx.env.storage().instance().get_ttl(), TTL_EXTEND_TO);
        });

        // Advance close to the threshold; merely reading the withdrawal
        // and the config re-extends both entries to the full TTL.
        ctx.env.ledger().with_mut(|ledger| {
            ledger.max_entry_ttl = TTL_EXTEND_TO * 3;
            ledger.sequence_number += TTL_EXTEND_TO - 100;
        });
        ctx.env.as_contract(&ctx.contract_id, || {
            assert_eq!(
                ctx.env
                    .storage()
                    .persistent()
                    .get_ttl(&DataKey::Withdrawal(id)),
                100
            );
            assert_eq!(ctx.env.storage().instance().get_ttl(), 100);
        });

        client.get_withdrawal(&id);
        client.get_config();
        ctx.env.as_contract(&ctx.contract_id, || {
            assert_eq!(
                ctx.env
                    .storage()
                    .persistent()
                    .get_ttl(&DataKey::Withdrawal(id)),
                TTL_EXTEND_TO
            );
            assert_eq!(ctx.env.storage().instance().get_ttl(), TTL_EXTEND_TO);
        });
    }
}

// Pre-deployment review findings (#1278). Test-only: not part of the
// release WASM.
#[cfg(test)]
mod audit_tests;
