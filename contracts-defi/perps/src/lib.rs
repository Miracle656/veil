#![no_std]
//! Veil perps: a perpetual futures market priced by Veil's price guard.
//!
//! A trader puts up collateral in one token (USDC on testnet) and takes a
//! leveraged long or short position on an asset's US dollar price, with no
//! expiry. The counterparty is a pool the contract holds: it receives losses
//! and fees, and pays profits. Every open, close and liquidation is priced by
//! the guard; when the guard has no answer, none of them can happen.
//!
//! - Opening sets aside the position's size in the pool, the most the
//!   position can win, so the pool can always pay every open position.
//! - The token balance this contract holds always equals the pool plus the
//!   traders' collateral.
//! - There is no admin and no upgrade. Anyone may add to the pool with
//!   `fund`; nobody can take money out of it but a winning trader.
//!
//! See docs/adr/0011-perps.md.

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, token, Address, Env, Symbol, Vec,
};

#[cfg(test)]
mod test;

/// Basis points in one.
const BPS: i128 = 10_000;
/// Seconds in a day, for the holding fee.
const DAY: i128 = 86_400;
/// The highest leverage a market may be configured to allow.
pub const MAX_LEVERAGE_LIMIT: u32 = 50;
/// The most open positions one trader may be configured to hold.
pub const MAX_POSITIONS_LIMIT: u32 = 50;

const DAY_IN_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const TTL_EXTEND: u32 = 90 * DAY_IN_LEDGERS;

// ---- The guard, as SEP-40 ----

/// A SEP-40 asset key, as the price guard takes it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// A SEP-40 price record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// What the market needs from the price guard.
#[contractclient(name = "GuardClient")]
pub trait Guard {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
}

// ---- Types ----

/// The market's settings, fixed at deployment.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// The highest leverage, a whole number.
    pub max_leverage: u32,
    /// Charged on the size to open, and again to close, in basis points.
    pub fee_bps: u32,
    /// Charged on the size for each day a position is open, by the second.
    pub hold_bps_per_day: u32,
    /// A position whose equity falls to this share of its size can be liquidated.
    pub maint_bps: u32,
    /// The liquidator's reward, as a share of the size, capped at what is left.
    pub liq_fee_bps: u32,
    /// The smallest collateral a position may have after the opening fee.
    pub min_collateral: i128,
    /// The most open positions one trader may hold.
    pub max_positions: u32,
}

/// An open position. Amounts are in the collateral token's units; prices are
/// the guard's, at its decimals.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub id: u64,
    pub owner: Address,
    pub long: bool,
    /// What the trader put up, less the opening fee.
    pub collateral: i128,
    /// The collateral before the fee, times the leverage.
    pub size: i128,
    pub entry_price: i128,
    /// Ledger time when it opened, in seconds.
    pub opened_at: u64,
}

/// A position valued at a price.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    pub position: Position,
    pub price: i128,
    /// Profit (positive) or loss, capped at the size.
    pub pnl: i128,
    /// The holding fee so far.
    pub hold_fee: i128,
    /// What closing now would charge.
    pub close_fee: i128,
    /// What closing now would pay, before taking zero as the floor.
    pub equity: i128,
    /// The price at which the position can be liquidated, at today's holding fee.
    pub liquidation_price: i128,
    pub liquidatable: bool,
}

/// The market at a glance.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    pub guard: Address,
    pub asset: Asset,
    pub token: Address,
    pub config: Config,
    /// The pool's money, set aside or not.
    pub pool: i128,
    /// The part of the pool set aside for open positions' best case.
    pub reserved: i128,
    /// The traders' collateral in open positions.
    pub collateral: i128,
    pub long_size: i128,
    pub short_size: i128,
    /// The guard's price now, or `None` when it has none.
    pub price: Option<i128>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PerpsError {
    /// The guard has no price: fewer than two fresh sources, or they disagree.
    PriceUnavailable = 1,
    BadAmount = 2,
    BadLeverage = 3,
    CollateralTooSmall = 4,
    /// The pool's money that is not set aside cannot cover the position's size.
    PoolTooSmall = 5,
    TooManyPositions = 6,
    NotFound = 7,
    NotOwner = 8,
    NotLiquidatable = 9,
    BadConfig = 10,
}

// ---- Events ----

#[contractevent]
#[derive(Clone, Debug)]
pub struct Funded {
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub pool: i128,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Opened {
    #[topic]
    pub owner: Address,
    pub id: u64,
    pub long: bool,
    pub collateral: i128,
    pub size: i128,
    pub price: i128,
    pub fee: i128,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Closed {
    #[topic]
    pub owner: Address,
    pub id: u64,
    pub price: i128,
    pub pnl: i128,
    pub fees: i128,
    pub payout: i128,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Liquidated {
    #[topic]
    pub owner: Address,
    pub id: u64,
    pub liquidator: Address,
    pub price: i128,
    pub reward: i128,
}

// ---- Storage ----

#[contracttype]
#[derive(Clone)]
struct Setup {
    guard: Address,
    asset: Asset,
    token: Address,
    config: Config,
}

#[contracttype]
#[derive(Clone)]
struct Totals {
    pool: i128,
    reserved: i128,
    collateral: i128,
    long_size: i128,
    short_size: i128,
}

#[contracttype]
enum Key {
    Setup,
    Totals,
    NextId,
    Position(u64),
    Owner(Address),
}

#[contract]
pub struct Perps;

#[contractimpl]
impl Perps {
    /// Fixes the market for good: the guard that prices it, the asset it
    /// trades, the collateral token and the settings.
    pub fn __constructor(env: Env, guard: Address, asset: Asset, token: Address, config: Config) {
        check_config(&env, &config);
        env.storage().instance().set(
            &Key::Setup,
            &Setup {
                guard,
                asset,
                token,
                config,
            },
        );
        env.storage().instance().set(
            &Key::Totals,
            &Totals {
                pool: 0,
                reserved: 0,
                collateral: 0,
                long_size: 0,
                short_size: 0,
            },
        );
        env.storage().instance().set(&Key::NextId, &1u64);
        bump_instance(&env);
    }

    /// Adds to the pool. The money stays in the market for good: it only
    /// ever leaves as a winning trader's profit.
    pub fn fund(env: Env, from: Address, amount: i128) {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, PerpsError::BadAmount);
        }
        let setup = load_setup(&env);
        token::TokenClient::new(&env, &setup.token).transfer(
            &from,
            env.current_contract_address(),
            &amount,
        );
        let mut totals = load_totals(&env);
        totals.pool += amount;
        save_totals(&env, &totals);
        Funded {
            from,
            amount,
            pool: totals.pool,
        }
        .publish(&env);
    }

    /// Opens a position of `collateral` times `leverage`, at the guard's
    /// price. Returns its id.
    pub fn open(env: Env, owner: Address, long: bool, collateral: i128, leverage: u32) -> u64 {
        owner.require_auth();
        let setup = load_setup(&env);
        let config = &setup.config;
        if collateral <= 0 {
            panic_with_error!(&env, PerpsError::BadAmount);
        }
        if leverage == 0 || leverage > config.max_leverage {
            panic_with_error!(&env, PerpsError::BadLeverage);
        }
        let size = collateral * leverage as i128;
        let fee = bps_up(size, config.fee_bps);
        let net = collateral - fee;
        if net < config.min_collateral {
            panic_with_error!(&env, PerpsError::CollateralTooSmall);
        }
        let mut ids = owner_ids(&env, &owner);
        if ids.len() >= config.max_positions {
            panic_with_error!(&env, PerpsError::TooManyPositions);
        }
        let price = price_or_fail(&env, &setup);

        let mut totals = load_totals(&env);
        totals.pool += fee;
        if totals.pool - totals.reserved < size {
            panic_with_error!(&env, PerpsError::PoolTooSmall);
        }
        token::TokenClient::new(&env, &setup.token).transfer(
            &owner,
            env.current_contract_address(),
            &collateral,
        );

        let id: u64 = env.storage().instance().get(&Key::NextId).unwrap_or(1);
        env.storage().instance().set(&Key::NextId, &(id + 1));
        let position = Position {
            id,
            owner: owner.clone(),
            long,
            collateral: net,
            size,
            entry_price: price,
            opened_at: env.ledger().timestamp(),
        };
        save_position(&env, &position);
        ids.push_back(id);
        save_owner_ids(&env, &owner, &ids);

        totals.collateral += net;
        totals.reserved += size;
        if long {
            totals.long_size += size;
        } else {
            totals.short_size += size;
        }
        save_totals(&env, &totals);

        Opened {
            owner,
            id,
            long,
            collateral: net,
            size,
            price,
            fee,
        }
        .publish(&env);
        id
    }

    /// Closes the owner's position at the guard's price and pays its equity,
    /// or nothing if that is below zero. Returns what was paid.
    pub fn close(env: Env, owner: Address, id: u64) -> i128 {
        owner.require_auth();
        let setup = load_setup(&env);
        let position = load_position(&env, id);
        if position.owner != owner {
            panic_with_error!(&env, PerpsError::NotOwner);
        }
        let price = price_or_fail(&env, &setup);
        let quote = quote_at(&env, &setup.config, &position, price);
        let payout = quote.equity.max(0);

        settle(&env, &position, payout);
        if payout > 0 {
            token::TokenClient::new(&env, &setup.token).transfer(
                &env.current_contract_address(),
                &owner,
                &payout,
            );
        }
        Closed {
            owner,
            id,
            price,
            pnl: quote.pnl,
            fees: quote.hold_fee + quote.close_fee,
            payout,
        }
        .publish(&env);
        payout
    }

    /// Liquidates a position whose equity is at or below the maintenance
    /// margin. The liquidator gets the reward, capped at what is left; the
    /// rest goes to the pool. Returns the reward.
    pub fn liquidate(env: Env, liquidator: Address, id: u64) -> i128 {
        liquidator.require_auth();
        let setup = load_setup(&env);
        let position = load_position(&env, id);
        let price = price_or_fail(&env, &setup);
        let quote = quote_at(&env, &setup.config, &position, price);
        if !quote.liquidatable {
            panic_with_error!(&env, PerpsError::NotLiquidatable);
        }
        let reward = quote
            .equity
            .max(0)
            .min(bps_down(position.size, setup.config.liq_fee_bps));

        settle(&env, &position, reward);
        if reward > 0 {
            token::TokenClient::new(&env, &setup.token).transfer(
                &env.current_contract_address(),
                &liquidator,
                &reward,
            );
        }
        Liquidated {
            owner: position.owner,
            id,
            liquidator,
            price,
            reward,
        }
        .publish(&env);
        reward
    }

    // ---- Reading ----

    pub fn market(env: Env) -> Market {
        let setup = load_setup(&env);
        let totals = load_totals(&env);
        let price = read_price(&env, &setup);
        Market {
            guard: setup.guard,
            asset: setup.asset,
            token: setup.token,
            config: setup.config,
            pool: totals.pool,
            reserved: totals.reserved,
            collateral: totals.collateral,
            long_size: totals.long_size,
            short_size: totals.short_size,
            price,
        }
    }

    pub fn position(env: Env, id: u64) -> Option<Position> {
        env.storage().persistent().get(&Key::Position(id))
    }

    /// The owner's open positions, oldest first.
    pub fn positions(env: Env, owner: Address) -> Vec<Position> {
        let mut out = Vec::new(&env);
        for id in owner_ids(&env, &owner).iter() {
            if let Some(position) = env.storage().persistent().get(&Key::Position(id)) {
                out.push_back(position);
            }
        }
        out
    }

    /// A position valued at the guard's price now.
    pub fn quote(env: Env, id: u64) -> Quote {
        let setup = load_setup(&env);
        let position = load_position(&env, id);
        let price = price_or_fail(&env, &setup);
        quote_at(&env, &setup.config, &position, price)
    }

    /// Every open position of the owner, valued at the guard's price now.
    pub fn quotes(env: Env, owner: Address) -> Vec<Quote> {
        let positions = Self::positions(env.clone(), owner);
        let mut out = Vec::new(&env);
        if positions.is_empty() {
            return out;
        }
        let setup = load_setup(&env);
        let price = price_or_fail(&env, &setup);
        for position in positions.iter() {
            out.push_back(quote_at(&env, &setup.config, &position, price));
        }
        out
    }
}

// ---- Arithmetic ----

/// `a / b` rounded towards minus infinity, for `b > 0`.
fn div_floor(a: i128, b: i128) -> i128 {
    let q = a / b;
    if a % b != 0 && a < 0 {
        q - 1
    } else {
        q
    }
}

/// `a / b` rounded towards plus infinity, for `a >= 0` and `b > 0`.
fn div_ceil(a: i128, b: i128) -> i128 {
    (a + b - 1) / b
}

fn bps_up(amount: i128, bps: u32) -> i128 {
    div_ceil(amount * bps as i128, BPS)
}

fn bps_down(amount: i128, bps: u32) -> i128 {
    amount * bps as i128 / BPS
}

/// Profit or loss at `price`, rounded against the trader and capped at the size.
fn pnl(position: &Position, price: i128) -> i128 {
    let move_ = if position.long {
        price - position.entry_price
    } else {
        position.entry_price - price
    };
    div_floor(position.size * move_, position.entry_price).min(position.size)
}

fn quote_at(env: &Env, config: &Config, position: &Position, price: i128) -> Quote {
    let pnl = pnl(position, price);
    let held = env.ledger().timestamp().saturating_sub(position.opened_at) as i128;
    let hold_fee = div_ceil(
        position.size * config.hold_bps_per_day as i128 * held,
        BPS * DAY,
    );
    let close_fee = bps_up(position.size, config.fee_bps);
    let equity = position.collateral + pnl - hold_fee - close_fee;
    let maintenance = bps_up(position.size, config.maint_bps);

    // Where the equity meets the maintenance margin, ignoring the profit cap,
    // which only matters for gains: long at entry × (1 + gap / size), short at
    // entry × (1 − gap / size), where the gap is usually negative.
    let gap = maintenance + hold_fee + close_fee - position.collateral;
    let shift = div_floor(position.entry_price * gap, position.size);
    let liquidation_price = if position.long {
        position.entry_price + shift
    } else {
        position.entry_price - shift
    }
    .max(0);

    Quote {
        position: position.clone(),
        price,
        pnl,
        hold_fee,
        close_fee,
        equity,
        liquidation_price,
        liquidatable: equity <= maintenance,
    }
}

fn check_config(env: &Env, config: &Config) {
    let leverage = config.max_leverage as i128;
    // At the highest leverage, the collateral left after both trading fees
    // must stay above the maintenance margin, or a new position could be
    // liquidated at once.
    let margin_ok = (config.maint_bps as i128 + 2 * config.fee_bps as i128) * leverage < BPS;
    let ok = (1..=MAX_LEVERAGE_LIMIT).contains(&config.max_leverage)
        && config.fee_bps <= 100
        && config.hold_bps_per_day <= 100
        && config.maint_bps >= 1
        && margin_ok
        && config.liq_fee_bps <= config.maint_bps
        && config.min_collateral > 0
        && (1..=MAX_POSITIONS_LIMIT).contains(&config.max_positions);
    if !ok {
        panic_with_error!(env, PerpsError::BadConfig);
    }
}

// ---- The guard's price ----

/// The guard's price, or `None` when it has none or the call fails.
fn read_price(env: &Env, setup: &Setup) -> Option<i128> {
    match GuardClient::new(env, &setup.guard).try_lastprice(&setup.asset) {
        Ok(Ok(Some(data))) if data.price > 0 => Some(data.price),
        _ => None,
    }
}

fn price_or_fail(env: &Env, setup: &Setup) -> i128 {
    read_price(env, setup).unwrap_or_else(|| panic_with_error!(env, PerpsError::PriceUnavailable))
}

// ---- Storage helpers ----

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

fn load_setup(env: &Env) -> Setup {
    bump_instance(env);
    env.storage().instance().get(&Key::Setup).unwrap()
}

fn load_totals(env: &Env) -> Totals {
    env.storage().instance().get(&Key::Totals).unwrap()
}

fn save_totals(env: &Env, totals: &Totals) {
    env.storage().instance().set(&Key::Totals, totals);
}

fn load_position(env: &Env, id: u64) -> Position {
    env.storage()
        .persistent()
        .get(&Key::Position(id))
        .unwrap_or_else(|| panic_with_error!(env, PerpsError::NotFound))
}

fn save_position(env: &Env, position: &Position) {
    let key = Key::Position(position.id);
    env.storage().persistent().set(&key, position);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn owner_ids(env: &Env, owner: &Address) -> Vec<u64> {
    env.storage()
        .persistent()
        .get(&Key::Owner(owner.clone()))
        .unwrap_or_else(|| Vec::new(env))
}

fn save_owner_ids(env: &Env, owner: &Address, ids: &Vec<u64>) {
    let key = Key::Owner(owner.clone());
    if ids.is_empty() {
        env.storage().persistent().remove(&key);
    } else {
        env.storage().persistent().set(&key, ids);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }
}

/// Removes a closed or liquidated position, and moves its collateral, less
/// what was `paid` out of the contract, into the pool.
fn settle(env: &Env, position: &Position, paid: i128) {
    env.storage()
        .persistent()
        .remove(&Key::Position(position.id));
    let mut ids = owner_ids(env, &position.owner);
    if let Some(index) = ids.first_index_of(position.id) {
        ids.remove(index);
    }
    save_owner_ids(env, &position.owner, &ids);

    let mut totals = load_totals(env);
    totals.collateral -= position.collateral;
    totals.reserved -= position.size;
    if position.long {
        totals.long_size -= position.size;
    } else {
        totals.short_size -= position.size;
    }
    totals.pool += position.collateral - paid;
    save_totals(env, &totals);
}
