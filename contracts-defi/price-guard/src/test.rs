//! The guard against stand-ins for its three kinds of source, each at its own
//! precision: Reflector (SEP-40, 14 decimals), RedStone (SEP-40, 8 decimals)
//! and Chainlink (a proxy storing 18 decimals and keyed by data id).

use super::*;
use soroban_sdk::{testutils::Address as _, testutils::Ledger, vec, Address, BytesN, Env, Symbol};

const NOW: u64 = 1_765_900_800;
const HOUR: u64 = 3_600;
/// One US cent at the guard's 14 decimals.
const CENT: i128 = 1_000_000_000_000;

// ---- Stand-in feeds ----

#[contracttype]
enum MockKey {
    Decimals,
    Broken,
    Price(Asset),
}

/// A SEP-40 feed whose prices, precision and health the test sets.
#[contract]
pub struct MockSep40;

#[contractimpl]
impl MockSep40 {
    pub fn set(env: Env, asset: Asset, price: i128, timestamp: u64) {
        env.storage()
            .instance()
            .set(&MockKey::Price(asset), &PriceData { price, timestamp });
    }
    pub fn set_decimals(env: Env, decimals: u32) {
        env.storage().instance().set(&MockKey::Decimals, &decimals);
    }
    pub fn break_feed(env: Env) {
        env.storage().instance().set(&MockKey::Broken, &true);
    }
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        if env.storage().instance().has(&MockKey::Broken) {
            panic!("feed is down");
        }
        env.storage().instance().get(&MockKey::Price(asset))
    }
    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&MockKey::Decimals).unwrap_or(14)
    }
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ProxyReadError {
    NoDataPresent = 50,
}

/// Chainlink's proxy: stores 18 decimals and truncates to what is asked for.
#[contract]
pub struct MockChainlink;

#[contractimpl]
impl MockChainlink {
    pub fn set(env: Env, data_id: BytesN<32>, answer_18: i128, timestamp: u64) {
        env.storage().instance().set(&data_id, &(answer_18, timestamp));
    }
    pub fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Result<Round, ProxyReadError> {
        let (answer, timestamp): (i128, u64) = env
            .storage()
            .instance()
            .get(&data_id)
            .ok_or(ProxyReadError::NoDataPresent)?;
        Ok(Round {
            answer: I256::from_i128(&env, answer / 10i128.pow(18 - decimals)),
            round_id: 7,
            timestamp,
        })
    }
}

// ---- A guard over XLM with all three ----

struct World {
    env: Env,
    guard: PriceGuardClient<'static>,
    reflector: MockSep40Client<'static>,
    redstone: MockSep40Client<'static>,
    chainlink: MockChainlinkClient<'static>,
    /// The guard's key for XLM: the asset's contract, as lending apps use.
    xlm: Asset,
    xlm_id: BytesN<32>,
}

impl World {
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(NOW);
        let reflector = env.register(MockSep40, ());
        let redstone = env.register(MockSep40, ());
        let chainlink = env.register(MockChainlink, ());
        let xlm = Asset::Stellar(Address::generate(&env));
        let xlm_id = BytesN::from_array(&env, &[1; 32]);
        let feeds = vec![
            &env,
            Feed {
                asset: xlm.clone(),
                sources: vec![
                    &env,
                    // Reflector keys by symbol and ticks every 5 minutes.
                    Source::Sep40(reflector.clone(), Asset::Other(Symbol::new(&env, "XLM")), 900),
                    // RedStone keys by the asset's contract.
                    Source::Sep40(redstone.clone(), xlm.clone(), 25 * HOUR),
                    Source::Chainlink(chainlink.clone(), xlm_id.clone(), 25 * HOUR),
                ],
                max_dev_bps: 150,
            },
        ];
        let guard = env.register(PriceGuard, (feeds,));
        let world = World {
            guard: PriceGuardClient::new(&env, &guard),
            reflector: MockSep40Client::new(&env, &reflector),
            redstone: MockSep40Client::new(&env, &redstone),
            chainlink: MockChainlinkClient::new(&env, &chainlink),
            env,
            xlm,
            xlm_id,
        };
        world.redstone.set_decimals(&8);
        world
    }

    /// Sets each source's price, given on the guard's scale, at its own precision.
    fn prices(&self, reflector: i128, redstone: i128, chainlink: i128) {
        self.reflector_at(reflector, NOW - 60);
        self.redstone_at(redstone, NOW - 2 * HOUR);
        self.chainlink_at(chainlink, NOW - 20 * HOUR);
    }
    fn reflector_at(&self, price: i128, timestamp: u64) {
        let key = Asset::Other(Symbol::new(&self.env, "XLM"));
        self.reflector.set(&key, &price, &timestamp);
    }
    fn redstone_at(&self, price: i128, timestamp: u64) {
        self.redstone.set(&self.xlm, &(price / 1_000_000), &timestamp);
    }
    fn chainlink_at(&self, price: i128, timestamp: u64) {
        self.chainlink.set(&self.xlm_id, &(price * 10_000), &timestamp);
    }
    fn period(&self) -> u64 {
        NOW - NOW % RESOLUTION as u64
    }
}

/// A price in ten-thousandths of a dollar, on the guard's scale: `usd(1190)`
/// is 0.1190 US dollars.
fn usd(ten_thousandths: i128) -> i128 {
    ten_thousandths * CENT / 100
}

// ---- Answers ----

#[test]
fn answers_with_the_median_of_three_agreeing_feeds() {
    let w = World::new();
    w.prices(usd(1190), usd(1192), usd(1195));
    let price = w.guard.lastprice(&w.xlm).expect("a price");
    assert_eq!(price.price, usd(1192));
    assert_eq!(price.timestamp, w.period());

    let inspection = w.guard.inspect(&w.xlm);
    assert_eq!(inspection.verdict, Verdict::Accepted);
    assert_eq!(
        inspection.readings,
        vec![
            &w.env,
            Reading::Fresh(usd(1190), NOW - 60),
            Reading::Fresh(usd(1192), NOW - 2 * HOUR),
            Reading::Fresh(usd(1195), NOW - 20 * HOUR),
        ]
    );
}

#[test]
fn speaks_sep40() {
    let w = World::new();
    w.prices(usd(1190), usd(1192), usd(1195));
    assert_eq!(w.guard.base(), Asset::Other(Symbol::new(&w.env, "USD")));
    assert_eq!(w.guard.decimals(), 14);
    assert_eq!(w.guard.resolution(), 300);
    assert_eq!(w.guard.assets(), vec![&w.env, w.xlm.clone()]);

    let last = w.guard.lastprice(&w.xlm);
    assert_eq!(w.guard.price(&w.xlm, &w.period()), last);
    // No history: another period has no record.
    assert_eq!(w.guard.price(&w.xlm, &(w.period() - 300)), None);
    assert_eq!(w.guard.prices(&w.xlm, &3), Some(vec![&w.env, last.unwrap()]));
    assert_eq!(w.guard.prices(&w.xlm, &0), None);
}

#[test]
fn shows_its_sources() {
    let w = World::new();
    let feed = w.guard.feed(&w.xlm).expect("configured");
    assert_eq!(feed.sources.len(), 3);
    assert_eq!(feed.max_dev_bps, 150);
}

// ---- Disagreement ----

#[test]
fn outvotes_one_wild_feed() {
    let w = World::new();
    w.prices(usd(1190), usd(1192), usd(1500));
    assert_eq!(w.guard.lastprice(&w.xlm).unwrap().price, usd(1192));
    let readings = w.guard.inspect(&w.xlm).readings;
    assert_eq!(readings.get(2), Some(Reading::Outlier(usd(1500), NOW - 20 * HOUR)));
}

#[test]
fn refuses_when_no_two_feeds_agree() {
    let w = World::new();
    w.prices(usd(1000), usd(1100), usd(1250));
    assert_eq!(w.guard.lastprice(&w.xlm), None);
    let inspection = w.guard.inspect(&w.xlm);
    assert_eq!(inspection.verdict, Verdict::FeedsDisagree);
    assert_eq!(inspection.price, None);
    for reading in inspection.readings.iter() {
        assert!(matches!(reading, Reading::Outlier(_, _)));
    }
}

#[test]
fn refuses_two_fresh_feeds_that_disagree() {
    let w = World::new();
    w.prices(usd(1190), usd(1300), usd(1195));
    w.chainlink_at(usd(1195), NOW - 26 * HOUR);
    assert_eq!(w.guard.inspect(&w.xlm).verdict, Verdict::FeedsDisagree);
    assert_eq!(w.guard.lastprice(&w.xlm), None);
}

// ---- Freshness ----

#[test]
fn drops_a_stale_feed_and_averages_the_other_two() {
    let w = World::new();
    w.prices(usd(1190), usd(1192), usd(1195));
    // Reflector ticks every 5 minutes; 1,000 seconds is past its 900-second limit.
    w.reflector_at(usd(1190), NOW - 1_000);
    let inspection = w.guard.inspect(&w.xlm);
    assert_eq!(inspection.readings.get(0), Some(Reading::Stale(usd(1190), NOW - 1_000)));
    assert_eq!(inspection.price, Some(usd(1192) + (usd(1195) - usd(1192)) / 2));
}

#[test]
fn refuses_with_only_one_fresh_feed() {
    let w = World::new();
    w.prices(usd(1190), usd(1192), usd(1195));
    w.redstone_at(usd(1192), NOW - 26 * HOUR);
    w.chainlink_at(usd(1195), NOW - 26 * HOUR);
    assert_eq!(w.guard.lastprice(&w.xlm), None);
    assert_eq!(w.guard.inspect(&w.xlm).verdict, Verdict::TooFewFreshFeeds);
}

#[test]
fn refuses_a_reading_dated_in_the_future() {
    let w = World::new();
    w.prices(usd(1190), usd(1192), usd(1195));
    // A millisecond timestamp read as seconds lands far in the future.
    w.redstone_at(usd(1192), NOW * 1_000);
    let inspection = w.guard.inspect(&w.xlm);
    assert_eq!(inspection.readings.get(1), Some(Reading::Stale(usd(1192), NOW * 1_000)));
    assert_eq!(inspection.verdict, Verdict::Accepted);
    // A minute of clock difference is allowed.
    w.redstone_at(usd(1192), NOW + MAX_CLOCK_SKEW);
    assert!(matches!(w.guard.inspect(&w.xlm).readings.get(1), Some(Reading::Fresh(_, _))));
}

// ---- Failing sources ----

#[test]
fn a_feed_that_traps_counts_as_missing() {
    let w = World::new();
    w.prices(usd(1190), usd(1192), usd(1195));
    w.redstone.break_feed();
    let inspection = w.guard.inspect(&w.xlm);
    assert_eq!(inspection.readings.get(1), Some(Reading::Missing));
    assert_eq!(inspection.verdict, Verdict::Accepted);
    assert!(w.guard.lastprice(&w.xlm).is_some());
}

#[test]
fn a_chainlink_error_counts_as_missing() {
    let w = World::new();
    w.reflector_at(usd(1190), NOW - 60);
    w.redstone_at(usd(1192), NOW - 2 * HOUR);
    // Nothing set for the data id: the proxy answers NoDataPresent.
    let inspection = w.guard.inspect(&w.xlm);
    assert_eq!(inspection.readings.get(2), Some(Reading::Missing));
    assert_eq!(inspection.price, Some(usd(1190) + (usd(1192) - usd(1190)) / 2));
}

#[test]
fn a_price_that_is_not_positive_counts_as_missing() {
    let w = World::new();
    w.prices(0, usd(1192), usd(1195));
    assert_eq!(w.guard.inspect(&w.xlm).readings.get(0), Some(Reading::Missing));
    w.prices(-5, usd(1192), usd(1195));
    assert_eq!(w.guard.inspect(&w.xlm).readings.get(0), Some(Reading::Missing));
}

#[test]
fn an_unknown_asset_gets_none_not_an_error() {
    let w = World::new();
    let btc = Asset::Other(Symbol::new(&w.env, "BTC"));
    assert_eq!(w.guard.lastprice(&btc), None);
    assert_eq!(w.guard.inspect(&btc).verdict, Verdict::UnknownAsset);
    assert_eq!(w.guard.feed(&btc), None);
}

#[test]
fn follows_a_feed_that_changes_its_decimals() {
    let w = World::new();
    w.prices(usd(1190), usd(1192), usd(1195));
    // RedStone's owner moves it to 10 decimals and its stored price follows.
    w.redstone.set_decimals(&10);
    w.redstone.set(&w.xlm, &(usd(1192) / 10_000), &(NOW - 60));
    assert_eq!(w.guard.lastprice(&w.xlm).unwrap().price, usd(1192));
}

// ---- Configuration ----

fn deploy(env: &Env, feeds: Vec<Feed>) {
    env.register(PriceGuard, (feeds,));
}

fn sources(env: &Env, count: u32, max_age: u64) -> Vec<Source> {
    let mut sources = Vec::new(env);
    for i in 0..count {
        let feed = env.register(MockSep40, ());
        sources.push_back(Source::Sep40(feed, Asset::Other(Symbol::new(env, "XLM")), max_age + i as u64));
    }
    sources
}

fn xlm_feed(env: &Env, sources: Vec<Source>, max_dev_bps: u32) -> Feed {
    Feed { asset: Asset::Other(Symbol::new(env, "XLM")), sources, max_dev_bps }
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn needs_at_least_one_asset() {
    let env = Env::default();
    deploy(&env, Vec::new(&env));
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn needs_two_sources_per_asset() {
    let env = Env::default();
    let feed = xlm_feed(&env, sources(&env, 1, 900), 150);
    deploy(&env, vec![&env, feed]);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn takes_at_most_five_sources_per_asset() {
    let env = Env::default();
    let feed = xlm_feed(&env, sources(&env, 6, 900), 150);
    deploy(&env, vec![&env, feed]);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn needs_some_tolerance() {
    let env = Env::default();
    let feed = xlm_feed(&env, sources(&env, 2, 900), 0);
    deploy(&env, vec![&env, feed]);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn refuses_a_tolerance_over_half() {
    let env = Env::default();
    let feed = xlm_feed(&env, sources(&env, 2, 900), MAX_DEV_BPS_LIMIT + 1);
    deploy(&env, vec![&env, feed]);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn refuses_the_same_asset_twice() {
    let env = Env::default();
    let feed = xlm_feed(&env, sources(&env, 2, 900), 150);
    deploy(&env, vec![&env, feed.clone(), feed]);
}

#[test]
#[should_panic(expected = "Error(Contract, #6)")]
fn needs_an_age_limit_on_every_source() {
    let env = Env::default();
    let mut list = sources(&env, 1, 900);
    let feed = env.register(MockSep40, ());
    list.push_back(Source::Sep40(feed, Asset::Other(Symbol::new(&env, "XLM")), 0));
    deploy(&env, vec![&env, xlm_feed(&env, list, 150)]);
}

// ---- The rule itself ----

#[test]
fn settles_on_the_median_when_most_agree() {
    // Four sources: the median is the mean of the middle two, and three of
    // the four are within 1 % of it.
    assert_eq!(settle(&[100, 101, 102, 140], 100), Ok(101));
    // Two of four is not more than half.
    assert_eq!(settle(&[100, 101, 130, 140], 100), Err(Verdict::FeedsDisagree));
    // Five sources, two wild ones on either side.
    assert_eq!(settle(&[50, 100, 101, 102, 200], 200), Ok(101));
}

#[test]
fn settles_two_by_their_mean_and_one_not_at_all() {
    assert_eq!(settle(&[10_000, 10_150], 150), Ok(10_075));
    assert_eq!(settle(&[10_000, 10_151], 150), Err(Verdict::FeedsDisagree));
    assert_eq!(settle(&[10_000], 150), Err(Verdict::TooFewFreshFeeds));
    assert_eq!(settle(&[], 150), Err(Verdict::TooFewFreshFeeds));
}

#[test]
fn measures_tolerance_against_the_lower_price() {
    // 150 bps of 10,000 is 150, so 10,150 is the edge.
    assert!(close(10_000, 10_150, 150));
    assert!(!close(10_000, 10_151, 150));
    assert!(close(10_150, 10_000, 150));
}

#[test]
fn rescales_each_precision_to_fourteen_decimals() {
    assert_eq!(rescale(11_920_000, 8), Some(usd(1192)));
    assert_eq!(rescale(usd(1192), 14), Some(usd(1192)));
    assert_eq!(rescale(usd(1192) * 10_000, 18), Some(usd(1192)));
    assert_eq!(rescale(i128::MAX, 0), None);
}
