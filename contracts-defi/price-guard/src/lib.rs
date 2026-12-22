#![no_std]
//! Veil price guard: a SEP-40 price feed whose every answer is checked
//! against two or more independent oracles.
//!
//! For each asset it reads every configured source (Reflector, RedStone's
//! SEP-40 contract or its feed for that asset, Chainlink's Data Feeds proxy),
//! puts their prices on one scale, drops any reading that is missing, not
//! positive, older than that source's own age limit or dated in the future,
//! and then:
//! - with three or more fresh readings, answers with their median, but only
//!   if more than half of them are within `max_dev_bps` of it;
//! - with two, answers with their mean, but only if they are within
//!   `max_dev_bps` of each other;
//! - with fewer than two, does not answer.
//!
//! There is no fallback to a single source, no admin and no upgrade: the
//! sources are fixed when the guard is deployed. Every source is called with
//! `try_`, so a feed that traps or errors counts as missing instead of
//! failing the caller's transaction.
//!
//! The guard keeps no history. SEP-40's `price` and `prices` answer only for
//! the current period, and `timestamp` is the start of the current period
//! (`floor(now / resolution) * resolution`), because the guard reads its
//! sources live and has already enforced each one's age limit.
//!
//! See docs/adr/0010-price-guard.md.

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error, Address,
    BytesN, Env, Symbol, Vec, I256, U256,
};

#[cfg(test)]
mod test;

/// Prices are reported with 14 decimals, Reflector's own precision.
pub const DECIMALS: u32 = 14;
/// The precision the guard asks of Chainlink's Data Feeds proxy: the 18
/// decimals it stores every feed at, and the precision Chainlink's
/// documentation tells consumers to ask for. The proxy serves a lower one only
/// while it is not below the feed's minimum, which Chainlink can raise.
const CHAINLINK_DECIMALS: u32 = 18;
/// SEP-40 resolution, in seconds: Reflector's tick, the fastest source.
pub const RESOLUTION: u32 = 300;
/// The most sources one asset may have, which bounds the cost of a read.
pub const MAX_SOURCES: u32 = 5;
/// A reading dated more than this many seconds ahead of the ledger is refused:
/// it is a clock or unit error (milliseconds read as seconds), not a price.
pub const MAX_CLOCK_SKEW: u64 = 60;
/// The widest disagreement an asset may be configured to tolerate: 50 %.
pub const MAX_DEV_BPS_LIMIT: u32 = 5_000;

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_TTL_EXTEND: u32 = 90 * DAY_IN_LEDGERS;

// ---- SEP-40 types, shared with the feeds it reads ----

/// A SEP-40 asset key.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// A SEP-40 price record: the price is `price / 10^decimals` in the base asset.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// What the guard needs from a SEP-40 feed (Reflector, RedStone's SEP-40).
#[contractclient(name = "Sep40Client")]
pub trait Sep40Feed {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn decimals(env: Env) -> u32;
}

/// A round from Chainlink's Data Feeds proxy. Timestamps are Unix seconds.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub answer: I256,
    pub round_id: u64,
    pub timestamp: u64,
}

/// What the guard needs from Chainlink's Data Feeds proxy, which serves every
/// feed from one contract and selects a feed by its 32-byte data id.
#[contractclient(name = "ChainlinkClient")]
pub trait ChainlinkProxy {
    fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Result<Round, soroban_sdk::Error>;
}

/// What the guard needs from one of RedStone's price feeds, a contract that
/// serves a single asset. It is not SEP-40: the price is a U256, and its time
/// is in Unix milliseconds.
///
/// The guard asks for the price and its time as two plain values rather than
/// through the feed's `read_price_and_timestamp` pair. If an upgrade of the
/// feed changed a plain value, decoding it fails and the source counts as
/// missing; a pair of another length would instead trap the guard itself,
/// and with it every read of the asset. Both reads see the same record, as
/// nothing can write to the feed between them inside one transaction.
#[contractclient(name = "RedStoneClient")]
pub trait RedStoneFeed {
    fn read_price(env: Env) -> Result<U256, soroban_sdk::Error>;
    fn read_timestamp(env: Env) -> Result<u64, soroban_sdk::Error>;
    fn decimals(env: Env) -> u64;
}

// ---- Configuration ----

/// One source of an asset's price.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Source {
    /// A SEP-40 feed: its address, the key it uses for this asset, and the
    /// oldest reading accepted, in seconds.
    Sep40(Address, Asset, u64),
    /// Chainlink's Data Feeds proxy: its address, the feed's data id, and the
    /// oldest round accepted, in seconds.
    Chainlink(Address, BytesN<32>, u64),
    /// RedStone's price feed for this one asset: its address, and the oldest
    /// price accepted, in seconds.
    RedStone(Address, u64),
}

/// The sources for one asset and how far they may disagree.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Feed {
    pub asset: Asset,
    pub sources: Vec<Source>,
    pub max_dev_bps: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ConfigError {
    NoFeeds = 1,
    TooFewSources = 2,
    TooManySources = 3,
    BadMaxDeviation = 4,
    DuplicateAsset = 5,
    BadMaxAge = 6,
}

// ---- What a read found ----

/// What one source said.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Reading {
    /// Fresh, and counted towards the price: the price at `DECIMALS`, and its time.
    Fresh(i128, u64),
    /// Fresh, but too far from the others to count.
    Outlier(i128, u64),
    /// Older than this source's age limit, or dated in the future.
    Stale(i128, u64),
    /// No usable answer: no data, an error, a price that is not positive, or a failed call.
    Missing,
}

/// The guard's decision for an asset.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Verdict {
    Accepted,
    TooFewFreshFeeds,
    FeedsDisagree,
    UnknownAsset,
}

/// A read with its working shown: what each source said, in configuration
/// order, and what the guard decided.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Inspection {
    pub verdict: Verdict,
    pub price: Option<i128>,
    pub timestamp: u64,
    pub readings: Vec<Reading>,
}

#[contracttype]
enum Key {
    Assets,
    Feed(Asset),
}

#[contract]
pub struct PriceGuard;

#[contractimpl]
impl PriceGuard {
    /// Fixes the guard's assets and their sources for good. Each asset needs
    /// two to `MAX_SOURCES` sources, each with a non-zero age limit, and a
    /// tolerance of 1 to `MAX_DEV_BPS_LIMIT` basis points.
    pub fn __constructor(env: Env, feeds: Vec<Feed>) {
        if feeds.is_empty() {
            panic_with_error!(&env, ConfigError::NoFeeds);
        }
        let mut assets: Vec<Asset> = Vec::new(&env);
        for feed in feeds.iter() {
            let count = feed.sources.len();
            if count < 2 {
                panic_with_error!(&env, ConfigError::TooFewSources);
            }
            if count > MAX_SOURCES {
                panic_with_error!(&env, ConfigError::TooManySources);
            }
            if feed.max_dev_bps == 0 || feed.max_dev_bps > MAX_DEV_BPS_LIMIT {
                panic_with_error!(&env, ConfigError::BadMaxDeviation);
            }
            for source in feed.sources.iter() {
                if max_age(&source) == 0 {
                    panic_with_error!(&env, ConfigError::BadMaxAge);
                }
            }
            if assets.contains(&feed.asset) {
                panic_with_error!(&env, ConfigError::DuplicateAsset);
            }
            assets.push_back(feed.asset.clone());
            env.storage().instance().set(&Key::Feed(feed.asset.clone()), &feed);
        }
        env.storage().instance().set(&Key::Assets, &assets);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
    }

    // ---- SEP-40 ----

    /// Prices are in US dollars.
    pub fn base(env: Env) -> Asset {
        Asset::Other(Symbol::new(&env, "USD"))
    }

    pub fn assets(env: Env) -> Vec<Asset> {
        env.storage()
            .instance()
            .get(&Key::Assets)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    pub fn resolution(_env: Env) -> u32 {
        RESOLUTION
    }

    /// The guarded price, or `None` when the sources do not give one.
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let inspection = Self::inspect(env, asset);
        Some(PriceData {
            price: inspection.price?,
            timestamp: inspection.timestamp,
        })
    }

    /// Answers only for the current period: the guard keeps no history.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        if timestamp != period_start(&env) {
            return None;
        }
        Self::lastprice(env, asset)
    }

    /// At most one record, the current one: the guard keeps no history.
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        if records == 0 {
            return None;
        }
        let last = Self::lastprice(env.clone(), asset)?;
        Some(Vec::from_array(&env, [last]))
    }

    // ---- Beyond SEP-40 ----

    /// The sources configured for an asset.
    pub fn feed(env: Env, asset: Asset) -> Option<Feed> {
        env.storage().instance().get(&Key::Feed(asset))
    }

    /// Reads every source for `asset` and shows what each said and what the
    /// guard decided. Never fails: a refusal is in `verdict`.
    pub fn inspect(env: Env, asset: Asset) -> Inspection {
        let timestamp = period_start(&env);
        let Some(feed) = Self::feed(env.clone(), asset) else {
            return Inspection {
                verdict: Verdict::UnknownAsset,
                price: None,
                timestamp,
                readings: Vec::new(&env),
            };
        };

        let mut readings: Vec<Reading> = Vec::new(&env);
        let mut fresh = [0i128; MAX_SOURCES as usize];
        let mut count = 0usize;
        for source in feed.sources.iter() {
            let reading = read(&env, &source);
            if let Reading::Fresh(price, _) = reading {
                fresh[count] = price;
                count += 1;
            }
            readings.push_back(reading);
        }

        let tolerance = feed.max_dev_bps as i128;
        let (verdict, price) = match settle(&fresh[..count], tolerance) {
            Ok(price) => (Verdict::Accepted, Some(price)),
            Err(verdict) => (verdict, None),
        };

        // Mark the fresh readings that did not count.
        let mut marked: Vec<Reading> = Vec::new(&env);
        for reading in readings.iter() {
            marked.push_back(match reading {
                Reading::Fresh(p, ts) => match price {
                    Some(agreed) if close(p, agreed, tolerance) => Reading::Fresh(p, ts),
                    _ => Reading::Outlier(p, ts),
                },
                other => other,
            });
        }

        Inspection {
            verdict,
            price,
            timestamp,
            readings: marked,
        }
    }
}

/// The start of the current SEP-40 period.
fn period_start(env: &Env) -> u64 {
    let now = env.ledger().timestamp();
    now - now % RESOLUTION as u64
}

fn max_age(source: &Source) -> u64 {
    match source {
        Source::Sep40(_, _, age) | Source::Chainlink(_, _, age) | Source::RedStone(_, age) => *age,
    }
}

/// What one source says now, on the guard's scale.
fn read(env: &Env, source: &Source) -> Reading {
    let got = match source {
        Source::Sep40(feed, key, _) => read_sep40(env, feed, key),
        Source::Chainlink(proxy, data_id, _) => read_chainlink(env, proxy, data_id),
        Source::RedStone(feed, _) => read_redstone(env, feed),
    };
    let Some((price, timestamp)) = got else {
        return Reading::Missing;
    };
    if price <= 0 {
        return Reading::Missing;
    }
    let now = env.ledger().timestamp();
    let future = timestamp > now.saturating_add(MAX_CLOCK_SKEW);
    let old = now.saturating_sub(timestamp) > max_age(source);
    if future || old {
        return Reading::Stale(price, timestamp);
    }
    Reading::Fresh(price, timestamp)
}

fn read_sep40(env: &Env, feed: &Address, key: &Asset) -> Option<(i128, u64)> {
    let client = Sep40Client::new(env, feed);
    let data = client.try_lastprice(key).ok()?.ok()??;
    // Read every time: RedStone's owner can change its decimals.
    let decimals = client.try_decimals().ok()?.ok()?;
    Some((rescale(data.price, decimals)?, data.timestamp))
}

fn read_chainlink(env: &Env, proxy: &Address, data_id: &BytesN<32>) -> Option<(i128, u64)> {
    // Read at the full precision and rescaled here, which drops the extra
    // digits just as the proxy does when asked for fewer.
    let round = ChainlinkClient::new(env, proxy)
        .try_latest_round(data_id, &CHAINLINK_DECIMALS)
        .ok()?
        .ok()?;
    Some((rescale(round.answer.to_i128()?, CHAINLINK_DECIMALS)?, round.timestamp))
}

fn read_redstone(env: &Env, feed: &Address) -> Option<(i128, u64)> {
    let client = RedStoneClient::new(env, feed);
    let price = client.try_read_price().ok()?.ok()?;
    let milliseconds = client.try_read_timestamp().ok()?.ok()?;
    let price = i128::try_from(price.to_u128()?).ok()?;
    // Read every time, as for SEP-40: RedStone's owner can change them.
    let decimals = u32::try_from(client.try_decimals().ok()?.ok()?).ok()?;
    Some((rescale(price, decimals)?, milliseconds / 1_000))
}

/// Puts a price with `from` decimals on the guard's scale.
fn rescale(price: i128, from: u32) -> Option<i128> {
    if from >= DECIMALS {
        Some(price / 10i128.checked_pow(from - DECIMALS)?)
    } else {
        price.checked_mul(10i128.checked_pow(DECIMALS - from)?)
    }
}

/// Whether two positive prices are within `bps` basis points of the lower.
fn close(a: i128, b: i128, bps: i128) -> bool {
    let low = if a < b { a } else { b };
    (a - b).abs().saturating_mul(10_000) <= bps.saturating_mul(low)
}

/// The agreed price of fresh readings on one scale, or why there is none.
fn settle(values: &[i128], bps: i128) -> Result<i128, Verdict> {
    let n = values.len();
    if n < 2 {
        return Err(Verdict::TooFewFreshFeeds);
    }
    let mut sorted = [0i128; MAX_SOURCES as usize];
    sorted[..n].copy_from_slice(values);
    for i in 1..n {
        let mut j = i;
        while j > 0 && sorted[j - 1] > sorted[j] {
            sorted.swap(j - 1, j);
            j -= 1;
        }
    }
    let sorted = &sorted[..n];
    if n == 2 {
        return if close(sorted[0], sorted[1], bps) {
            Ok(sorted[0] + (sorted[1] - sorted[0]) / 2)
        } else {
            Err(Verdict::FeedsDisagree)
        };
    }
    let median = if n % 2 == 1 {
        sorted[n / 2]
    } else {
        sorted[n / 2 - 1] + (sorted[n / 2] - sorted[n / 2 - 1]) / 2
    };
    let agreeing = sorted.iter().filter(|&&p| close(p, median, bps)).count();
    if agreeing * 2 > n {
        Ok(median)
    } else {
        Err(Verdict::FeedsDisagree)
    }
}
