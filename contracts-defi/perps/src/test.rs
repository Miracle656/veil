extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, AuthorizedFunction, EnvTestConfig, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Symbol,
};

/// One USDC, at 7 decimals.
const UNIT: i128 = 10_000_000;
/// $0.10, at the guard's 14 decimals.
const PRICE: i128 = 10_000_000_000_000;
const START: u64 = 1_000_000;

// ---- A guard whose answer the test sets ----

#[contracttype]
enum MockKey {
    Price,
    Trap,
}

#[contract]
pub struct MockGuard;

#[contractimpl]
impl MockGuard {
    pub fn set_price(env: Env, price: Option<i128>) {
        env.storage().instance().set(&MockKey::Price, &price);
    }

    pub fn set_trap(env: Env, trap: bool) {
        env.storage().instance().set(&MockKey::Trap, &trap);
    }

    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        if env
            .storage()
            .instance()
            .get(&MockKey::Trap)
            .unwrap_or(false)
        {
            panic!("the guard traps");
        }
        let price: Option<i128> = env
            .storage()
            .instance()
            .get(&MockKey::Price)
            .unwrap_or(None);
        price.map(|price| PriceData {
            price,
            timestamp: env.ledger().timestamp(),
        })
    }
}

// ---- Setup ----

struct Test<'a> {
    env: Env,
    perps: PerpsClient<'a>,
    guard: MockGuardClient<'a>,
    token: TokenClient<'a>,
    trader: Address,
}

fn config() -> Config {
    Config {
        max_leverage: 10,
        fee_bps: 10,
        hold_bps_per_day: 3,
        maint_bps: 100,
        liq_fee_bps: 20,
        min_collateral: UNIT / 10,
        max_positions: 10,
    }
}

fn setup_with_pool<'a>(pool: i128) -> Test<'a> {
    setup_in(Env::default(), pool)
}

fn setup_in<'a>(env: Env, pool: i128) -> Test<'a> {
    env.mock_all_auths();
    env.ledger().with_mut(|ledger| ledger.timestamp = START);

    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = TokenClient::new(&env, &sac.address());
    let minter = StellarAssetClient::new(&env, &sac.address());

    let guard_id = env.register(MockGuard, ());
    let guard = MockGuardClient::new(&env, &guard_id);
    guard.set_price(&Some(PRICE));

    let asset = Asset::Other(Symbol::new(&env, "XLM"));
    let perps_id = env.register(Perps, (guard_id, asset, sac.address(), config()));
    let perps = PerpsClient::new(&env, &perps_id);

    let trader = Address::generate(&env);
    let funder = Address::generate(&env);
    minter.mint(&trader, &(1_000 * UNIT));
    minter.mint(&funder, &(100_000 * UNIT));
    if pool > 0 {
        perps.fund(&funder, &pool);
    }
    Test {
        env,
        perps,
        guard,
        token,
        trader,
    }
}

fn setup<'a>() -> Test<'a> {
    setup_with_pool(1_000 * UNIT)
}

/// The contract's token balance is the pool plus the collateral, and the
/// pool covers every open position's best case.
fn assert_books(t: &Test) {
    let market = t.perps.market();
    assert_eq!(
        t.token.balance(&t.perps.address),
        market.pool + market.collateral
    );
    assert!(market.pool >= market.reserved);
    assert_eq!(market.reserved, market.long_size + market.short_size);
}

/// The error a `try_` call reports for a contract error.
fn err(error: PerpsError) -> soroban_sdk::Error {
    error.into()
}

fn set_price(t: &Test, price: i128) {
    t.guard.set_price(&Some(price));
}

fn wait(t: &Test, seconds: u64) {
    t.env
        .ledger()
        .with_mut(|ledger| ledger.timestamp += seconds);
}

/// `PRICE` times `percent` / 100.
fn at(percent: i128) -> i128 {
    PRICE * percent / 100
}

// ---- Opening ----

#[test]
fn opening_takes_the_fee_and_sets_aside_the_size() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &5);
    assert_eq!(id, 1);

    // Size 50 USDC; the fee is 0.10 % of it, 0.05 USDC.
    let position = t.perps.position(&id).unwrap();
    assert_eq!(position.size, 50 * UNIT);
    assert_eq!(position.collateral, 10 * UNIT - UNIT / 20);
    assert_eq!(position.entry_price, PRICE);
    assert_eq!(position.opened_at, START);
    assert!(position.long);

    let market = t.perps.market();
    assert_eq!(market.pool, 1_000 * UNIT + UNIT / 20);
    assert_eq!(market.reserved, 50 * UNIT);
    assert_eq!(market.long_size, 50 * UNIT);
    assert_eq!(market.short_size, 0);
    assert_eq!(market.price, Some(PRICE));
    assert_eq!(t.token.balance(&t.trader), 990 * UNIT);
    assert_eq!(t.perps.positions(&t.trader).len(), 1);
    assert_books(&t);
}

#[test]
fn opening_needs_the_owners_authorization() {
    let t = setup();
    t.perps.open(&t.trader, &true, &(10 * UNIT), &5);
    let auths = t.env.auths();
    assert_eq!(auths.len(), 1);
    let (who, invocation) = &auths[0];
    assert_eq!(who, &t.trader);
    match &invocation.function {
        AuthorizedFunction::Contract((contract, name, _)) => {
            assert_eq!(contract, &t.perps.address);
            assert_eq!(name, &Symbol::new(&t.env, "open"));
        }
        _ => panic!("expected a contract call"),
    }
    // The collateral's transfer, authorized by the same signature.
    assert_eq!(invocation.sub_invocations.len(), 1);
}

#[test]
fn leverage_and_collateral_have_limits() {
    let t = setup();
    assert_eq!(
        t.perps.try_open(&t.trader, &true, &(10 * UNIT), &0),
        Err(Ok(err(PerpsError::BadLeverage)))
    );
    assert_eq!(
        t.perps.try_open(&t.trader, &true, &(10 * UNIT), &11),
        Err(Ok(err(PerpsError::BadLeverage)))
    );
    assert_eq!(
        t.perps.try_open(&t.trader, &true, &0, &2),
        Err(Ok(err(PerpsError::BadAmount)))
    );
    // 0.1 USDC at 1x pays a 0.0001 USDC fee, leaving less than the 0.1 minimum.
    assert_eq!(
        t.perps.try_open(&t.trader, &true, &(UNIT / 10), &1),
        Err(Ok(err(PerpsError::CollateralTooSmall)))
    );
    assert_books(&t);
}

#[test]
fn the_pool_must_cover_the_size() {
    let t = setup_with_pool(100 * UNIT);
    // 100 USDC of size fits a 100 USDC pool (plus its 0.1 USDC fee).
    t.perps.open(&t.trader, &true, &(10 * UNIT), &10);
    // Nothing is left unreserved for 10 more.
    assert_eq!(
        t.perps.try_open(&t.trader, &false, &UNIT, &10),
        Err(Ok(err(PerpsError::PoolTooSmall)))
    );
    assert_books(&t);
}

#[test]
fn an_empty_pool_takes_no_positions() {
    let t = setup_with_pool(0);
    assert_eq!(
        t.perps.try_open(&t.trader, &true, &UNIT, &1),
        Err(Ok(err(PerpsError::PoolTooSmall)))
    );
}

#[test]
fn a_trader_holds_ten_positions_at_most() {
    let t = setup();
    for _ in 0..10 {
        t.perps.open(&t.trader, &true, &UNIT, &1);
    }
    assert_eq!(
        t.perps.try_open(&t.trader, &true, &UNIT, &1),
        Err(Ok(err(PerpsError::TooManyPositions)))
    );
    t.perps.close(&t.trader, &3);
    t.perps.open(&t.trader, &false, &UNIT, &1);
    let ids: std::vec::Vec<u64> = t.perps.positions(&t.trader).iter().map(|p| p.id).collect();
    assert_eq!(ids, std::vec![1, 2, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert_books(&t);
}

// ---- Closing ----

#[test]
fn a_long_wins_when_the_price_rises() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &5);
    set_price(&t, at(110));

    let quote = t.perps.quote(&id);
    assert_eq!(quote.pnl, 5 * UNIT);
    assert_eq!(quote.close_fee, UNIT / 20);
    assert_eq!(quote.hold_fee, 0);
    // 9.95 collateral + 5 profit - 0.05 to close.
    assert_eq!(quote.equity, 149 * UNIT / 10);
    assert!(!quote.liquidatable);

    assert_eq!(t.perps.close(&t.trader, &id), 149 * UNIT / 10);
    assert_eq!(t.token.balance(&t.trader), 990 * UNIT + 149 * UNIT / 10);
    assert!(t.perps.position(&id).is_none());
    assert_eq!(t.perps.positions(&t.trader).len(), 0);

    let market = t.perps.market();
    // The pool paid 4.95 more than the collateral and kept the 0.05 opening fee.
    assert_eq!(market.pool, 1_000 * UNIT + UNIT / 20 - 495 * UNIT / 100);
    assert_eq!(market.reserved, 0);
    assert_eq!(market.collateral, 0);
    assert_books(&t);
}

#[test]
fn a_long_loses_when_the_price_falls() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &5);
    set_price(&t, at(90));
    // 9.95 - 5 - 0.05.
    assert_eq!(t.perps.close(&t.trader, &id), 49 * UNIT / 10);
    assert_books(&t);
}

#[test]
fn a_short_wins_when_the_price_falls_and_loses_when_it_rises() {
    let t = setup();
    let win = t.perps.open(&t.trader, &false, &(10 * UNIT), &5);
    let lose = t.perps.open(&t.trader, &false, &(10 * UNIT), &5);
    assert_eq!(t.perps.market().short_size, 100 * UNIT);

    set_price(&t, at(90));
    assert_eq!(t.perps.close(&t.trader, &win), 149 * UNIT / 10);
    set_price(&t, at(110));
    assert_eq!(t.perps.close(&t.trader, &lose), 49 * UNIT / 10);
    assert_books(&t);
}

#[test]
fn the_most_a_position_can_win_is_its_size() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &2);
    set_price(&t, at(300));
    let quote = t.perps.quote(&id);
    assert_eq!(quote.pnl, 20 * UNIT);
    // 9.98 + 20 - 0.02.
    assert_eq!(t.perps.close(&t.trader, &id), 2_996 * UNIT / 100);
    assert_books(&t);
}

#[test]
fn a_short_cannot_win_more_than_its_size() {
    let t = setup();
    let id = t.perps.open(&t.trader, &false, &(10 * UNIT), &2);
    set_price(&t, 1);
    assert!(t.perps.quote(&id).pnl <= 20 * UNIT);
    t.perps.close(&t.trader, &id);
    assert_books(&t);
}

#[test]
fn a_wiped_out_position_closes_for_nothing() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &10);
    set_price(&t, at(50));
    assert!(t.perps.quote(&id).equity < 0);
    assert_eq!(t.perps.close(&t.trader, &id), 0);
    // The pool keeps the collateral: 9.9, plus the 0.1 opening fee.
    assert_eq!(t.perps.market().pool, 1_010 * UNIT);
    assert_books(&t);
}

#[test]
fn only_the_owner_closes() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &5);
    let stranger = Address::generate(&t.env);
    assert_eq!(
        t.perps.try_close(&stranger, &id),
        Err(Ok(err(PerpsError::NotOwner)))
    );
    assert_eq!(
        t.perps.try_close(&t.trader, &99),
        Err(Ok(err(PerpsError::NotFound)))
    );
    assert_books(&t);
}

#[test]
fn losses_round_against_the_trader() {
    let t = setup();
    // 3 units of size per unit of collateral at 3x; a third of a percent move
    // leaves a remainder in the division.
    let id = t.perps.open(&t.trader, &true, &(UNIT + 1), &3);
    set_price(&t, PRICE - PRICE / 300);
    let size = 3 * (UNIT + 1);
    let exact_loss = size / 300; // truncated towards zero
    assert_eq!(t.perps.quote(&id).pnl, -(exact_loss + 1));
}

// ---- Holding fee ----

#[test]
fn the_holding_fee_grows_by_the_second() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &10);
    // Size 100 USDC: 0.03 % a day is 0.03 USDC a day.
    wait(&t, 86_400);
    assert_eq!(t.perps.quote(&id).hold_fee, 3 * UNIT / 100);
    wait(&t, 43_200);
    assert_eq!(t.perps.quote(&id).hold_fee, 45 * UNIT / 1_000);
    // One more second adds about 3.5 units, rounded up.
    wait(&t, 1);
    let hold_fee = t.perps.quote(&id).hold_fee;
    assert_eq!(hold_fee, 45 * UNIT / 1_000 + 4);
    // Closing at the entry price pays the collateral less both fees.
    let paid = t.perps.close(&t.trader, &id);
    assert_eq!(paid, 99 * UNIT / 10 - UNIT / 10 - hold_fee);
    assert_books(&t);
}

// ---- Liquidation ----

#[test]
fn liquidation_starts_at_the_maintenance_margin() {
    let t = setup();
    // 10x long of 10 USDC: size 100, collateral 9.9, maintenance 1, closing fee 0.1.
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &10);
    let quote = t.perps.quote(&id);
    // 9.9 + pnl - 0.1 = 1 at a fall of 8.8 %.
    assert_eq!(quote.liquidation_price, at(912) / 10);

    let keeper = Address::generate(&t.env);
    set_price(&t, at(913) / 10);
    assert!(!t.perps.quote(&id).liquidatable);
    assert_eq!(
        t.perps.try_liquidate(&keeper, &id),
        Err(Ok(err(PerpsError::NotLiquidatable)))
    );

    set_price(&t, at(912) / 10);
    assert!(t.perps.quote(&id).liquidatable);
    // Equity 1 USDC; the reward is 0.2 % of the size, 0.2 USDC.
    assert_eq!(t.perps.liquidate(&keeper, &id), UNIT / 5);
    assert_eq!(t.token.balance(&keeper), UNIT / 5);
    assert_eq!(t.token.balance(&t.trader), 990 * UNIT);
    assert!(t.perps.position(&id).is_none());
    // The pool: the 0.1 opening fee, plus 9.9 collateral less the 0.2 reward.
    assert_eq!(
        t.perps.market().pool,
        1_000 * UNIT + UNIT / 10 + 97 * UNIT / 10
    );
    assert_books(&t);
}

#[test]
fn a_short_is_liquidated_when_the_price_rises() {
    let t = setup();
    let id = t.perps.open(&t.trader, &false, &(10 * UNIT), &10);
    assert_eq!(t.perps.quote(&id).liquidation_price, at(1088) / 10);
    set_price(&t, at(1088) / 10);
    let keeper = Address::generate(&t.env);
    assert_eq!(t.perps.liquidate(&keeper, &id), UNIT / 5);
    assert_books(&t);
}

#[test]
fn a_wiped_out_position_pays_no_reward() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &10);
    set_price(&t, at(50));
    let keeper = Address::generate(&t.env);
    assert_eq!(t.perps.liquidate(&keeper, &id), 0);
    assert_eq!(t.token.balance(&keeper), 0);
    assert_books(&t);
}

#[test]
fn time_alone_can_make_a_position_liquidatable() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &10);
    set_price(&t, at(913) / 10);
    assert!(!t.perps.quote(&id).liquidatable);
    // The holding fee eats the last 0.1 USDC above the margin in about 3.3 days.
    wait(&t, 4 * 86_400);
    assert!(t.perps.quote(&id).liquidatable);
    let keeper = Address::generate(&t.env);
    t.perps.liquidate(&keeper, &id);
    assert_books(&t);
}

// ---- No price, no trade ----

#[test]
fn without_a_price_nothing_trades() {
    let t = setup();
    let id = t.perps.open(&t.trader, &true, &(10 * UNIT), &10);
    t.guard.set_price(&None);

    assert_eq!(
        t.perps.try_open(&t.trader, &true, &(10 * UNIT), &2),
        Err(Ok(err(PerpsError::PriceUnavailable)))
    );
    assert_eq!(
        t.perps.try_close(&t.trader, &id),
        Err(Ok(err(PerpsError::PriceUnavailable)))
    );
    let keeper = Address::generate(&t.env);
    assert_eq!(
        t.perps.try_liquidate(&keeper, &id),
        Err(Ok(err(PerpsError::PriceUnavailable)))
    );
    assert_eq!(
        t.perps.try_quotes(&t.trader),
        Err(Ok(err(PerpsError::PriceUnavailable)))
    );
    assert_eq!(t.perps.market().price, None);
    // The position waits, untouched.
    assert!(t.perps.position(&id).is_some());
    assert_books(&t);

    set_price(&t, PRICE);
    t.perps.close(&t.trader, &id);
    assert_books(&t);
}

#[test]
fn a_guard_that_traps_counts_as_no_price() {
    let t = setup();
    t.guard.set_trap(&true);
    assert_eq!(
        t.perps.try_open(&t.trader, &true, &(10 * UNIT), &2),
        Err(Ok(err(PerpsError::PriceUnavailable)))
    );
    assert_eq!(t.perps.market().price, None);
}

#[test]
fn quotes_with_no_positions_need_no_price() {
    let t = setup();
    t.guard.set_price(&None);
    assert_eq!(t.perps.quotes(&t.trader).len(), 0);
}

// ---- Funding the pool ----

#[test]
fn funding_adds_to_the_pool() {
    let t = setup_with_pool(0);
    let funder = Address::generate(&t.env);
    StellarAssetClient::new(&t.env, &t.token.address).mint(&funder, &(5 * UNIT));
    t.perps.fund(&funder, &(5 * UNIT));
    assert_eq!(t.perps.market().pool, 5 * UNIT);
    assert_eq!(
        t.perps.try_fund(&funder, &0),
        Err(Ok(err(PerpsError::BadAmount)))
    );
    assert_books(&t);
}

// ---- Another asset ----

/// $45,763.56, at the guard's 14 decimals.
const BTC_PRICE: i128 = 4_576_356 * 1_000_000_000_000;

#[test]
fn a_bitcoin_market_keeps_the_same_arithmetic() {
    let t = setup();
    set_price(&t, BTC_PRICE);
    let long = t.perps.open(&t.trader, &true, &(2 * UNIT), &5);
    let short = t.perps.open(&t.trader, &false, &(2 * UNIT), &5);

    // Size 10 USDC, less a 0.01 USDC fee. The long's liquidation price is
    // where 1.99 of collateral less the 0.01 closing fee meets 0.10 of
    // maintenance: 18.8 % under the entry. The short's is as far above it.
    let quote = t.perps.quote(&long);
    assert_eq!(quote.position.collateral, 19_900_000);
    assert_eq!(quote.liquidation_price, BTC_PRICE * 812 / 1_000);
    assert_eq!(
        t.perps.quote(&short).liquidation_price,
        BTC_PRICE * 1_188 / 1_000
    );
    assert!(!quote.liquidatable);

    // Up 2 %: the long gains 0.20 USDC and the short loses it.
    set_price(&t, BTC_PRICE * 102 / 100);
    assert_eq!(t.perps.quote(&long).pnl, UNIT / 5);
    assert_eq!(t.perps.quote(&short).pnl, -(UNIT / 5));
    assert_eq!(t.perps.close(&t.trader, &long), 2 * UNIT + UNIT / 5 - 200_000);
    assert_eq!(t.perps.close(&t.trader, &short), 2 * UNIT - UNIT / 5 - 200_000);
    assert_books(&t);
}

#[test]
fn prices_far_above_todays_do_not_overflow() {
    let t = setup_with_pool(100_000 * UNIT);
    // $10,000,000 a coin, and the largest position this trader can open.
    set_price(&t, 10_000_000 * 100_000_000_000_000);
    let id = t.perps.open(&t.trader, &false, &(1_000 * UNIT), &10);
    set_price(&t, 20_000_000 * 100_000_000_000_000);
    let quote = t.perps.quote(&id);
    assert_eq!(quote.pnl, -(10_000 * UNIT));
    assert!(quote.liquidatable);
    assert_eq!(t.perps.close(&t.trader, &id), 0);
    assert_books(&t);
}

// ---- Settings ----

fn register_with(config: Config) {
    let env = Env::default();
    let guard = env.register(MockGuard, ());
    let token = Address::generate(&env);
    env.register(
        Perps,
        (guard, Asset::Other(Symbol::new(&env, "XLM")), token, config),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #10)")]
fn no_leverage_is_refused() {
    register_with(Config {
        max_leverage: 0,
        ..config()
    });
}

#[test]
#[should_panic(expected = "Error(Contract, #10)")]
fn a_margin_too_thin_for_the_leverage_is_refused() {
    // At 10x the collateral is 10 % of the size: a 9 % margin plus two 0.5 % fees leaves nothing.
    register_with(Config {
        maint_bps: 900,
        fee_bps: 50,
        ..config()
    });
}

#[test]
#[should_panic(expected = "Error(Contract, #10)")]
fn a_reward_above_the_margin_is_refused() {
    register_with(Config {
        liq_fee_bps: 101,
        ..config()
    });
}

#[test]
fn the_testnet_settings_are_accepted() {
    register_with(config());
}

// ---- Many steps ----

/// A deterministic random walk: opens, price moves, time, closes and
/// liquidations by several traders. After every step the books balance and
/// the pool covers every open position's best case.
#[test]
fn the_books_balance_through_a_random_walk() {
    // A property test: its ledger snapshot would be 300 steps of noise.
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    let t = setup_in(env, 300 * UNIT);
    t.env.cost_estimate().budget().reset_unlimited();
    let minter = StellarAssetClient::new(&t.env, &t.token.address);
    let traders: std::vec::Vec<Address> = (0..4).map(|_| Address::generate(&t.env)).collect();
    for trader in &traders {
        minter.mint(trader, &(1_000 * UNIT));
    }
    let keeper = Address::generate(&t.env);

    let mut seed: u64 = 0x5eed;
    let mut next = |bound: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % bound
    };
    let mut price = PRICE;
    let (mut opened, mut closed, mut liquidated, mut refused) = (0, 0, 0, 0);

    for _ in 0..300 {
        match next(10) {
            0..=3 => {
                let trader = &traders[next(4) as usize];
                let collateral = (next(20) as i128 + 1) * UNIT / 2;
                let leverage = next(10) as u32 + 1;
                match t
                    .perps
                    .try_open(trader, &(next(2) == 0), &collateral, &leverage)
                {
                    Ok(_) => opened += 1,
                    Err(_) => refused += 1,
                }
            }
            4..=5 => {
                // Up to 6 % either way.
                let change = next(1_201) as i128 - 600;
                price = (price + price * change / 10_000).max(PRICE / 10);
                set_price(&t, price);
            }
            6 => wait(&t, next(3 * 86_400)),
            _ => {
                let trader = &traders[next(4) as usize];
                if let Some(position) = t.perps.positions(trader).first() {
                    if t.perps.quote(&position.id).liquidatable && next(2) == 0 {
                        t.perps.liquidate(&keeper, &position.id);
                        liquidated += 1;
                    } else {
                        t.perps.close(trader, &position.id);
                        closed += 1;
                    }
                }
            }
        }
        assert_books(&t);
    }
    // The walk exercised every path.
    assert!(
        opened > 20 && closed > 10 && liquidated > 0,
        "{opened} {closed} {liquidated} {refused}"
    );
}
