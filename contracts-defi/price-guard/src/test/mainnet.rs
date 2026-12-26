//! The guard against the oracles it reads on mainnet, instead of stand-ins.
//!
//! `fixtures/mainnet.json` holds the code and storage of Reflector, RedStone,
//! Chainlink and the deployed 0.4.0 guard at one mainnet ledger. Kanatoko
//! replays them here without a network, and the guard in this checkout reads
//! them with the deployed guard's own sources.

use super::*;
use kanatoko::{mainnet, ScenarioFork};

const FIXTURE: &str = "fixtures/mainnet.json";
/// Guard 0.4.0 on mainnet (deployments.json).
const DEPLOYED: &str = "CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ";

struct Mainnet {
    env: Env,
    deployed: PriceGuardClient<'static>,
    /// This checkout's guard, with the deployed one's assets, sources and tolerances.
    local: PriceGuardClient<'static>,
}

impl Mainnet {
    fn new(fork: &ScenarioFork) -> Self {
        let env = fork.env().clone();
        let deployed = PriceGuardClient::new(&env, &fork.contract(DEPLOYED));
        let mut feeds = Vec::new(&env);
        for asset in deployed.assets().iter() {
            feeds.push_back(deployed.feed(&asset).unwrap());
        }
        let local = env.register(PriceGuard, (feeds,));
        Mainnet {
            local: PriceGuardClient::new(&env, &local),
            deployed,
            env,
        }
    }
}

/// Runs offline. A read of an entry the fixture lacks fails the replay.
fn replay(scenario: impl Fn(&Mainnet)) {
    mainnet()
        .cache(FIXTURE)
        .offline()
        .run(|fork| scenario(&Mainnet::new(fork)))
        .unwrap();
}

#[test]
fn reads_every_source_as_the_deployed_guard_does() {
    replay(|m| {
        let assets = m.deployed.assets();
        assert_eq!(assets.len(), 5);
        for asset in assets.iter() {
            let inspection = m.local.inspect(&asset);
            assert_eq!(inspection.verdict, Verdict::Accepted);
            assert_eq!(inspection.readings.len(), 3);
            for reading in inspection.readings.iter() {
                assert!(
                    matches!(reading, Reading::Fresh(_, _)),
                    "{asset:?}: {reading:?}"
                );
            }
            assert_eq!(inspection, m.deployed.inspect(&asset));
        }
    });
}

#[test]
fn answers_without_reflector_once_its_price_is_too_old() {
    replay(|m| {
        let btc = Asset::Other(Symbol::new(&m.env, "BTC"));
        let feed = m.local.feed(&btc).unwrap();
        let Some(Source::Sep40(reflector, key, max_age)) = feed.sources.get(0) else {
            panic!("Reflector is BTC's first source");
        };
        let tick = Sep40Client::new(&m.env, &reflector)
            .lastprice(&key)
            .unwrap();

        m.env.ledger().set_timestamp(tick.timestamp + max_age);
        let inspection = m.local.inspect(&btc);
        assert_eq!(
            inspection.readings.get(0),
            Some(Reading::Fresh(tick.price, tick.timestamp))
        );

        // Reflector still gives the same price a second later: only the
        // guard's own limit drops it.
        m.env.ledger().set_timestamp(tick.timestamp + max_age + 1);
        assert_eq!(
            Sep40Client::new(&m.env, &reflector).lastprice(&key),
            Some(tick.clone())
        );
        let inspection = m.local.inspect(&btc);
        assert_eq!(
            inspection.readings.get(0),
            Some(Reading::Stale(tick.price, tick.timestamp))
        );
        let (Some(Reading::Fresh(redstone, _)), Some(Reading::Fresh(chainlink, _))) =
            (inspection.readings.get(1), inspection.readings.get(2))
        else {
            panic!("RedStone and Chainlink are still fresh");
        };
        assert_eq!(inspection.price, Some((redstone + chainlink) / 2));
    });
}

/// Captures mainnet again: `cargo test -p veil-price-guard refresh_fixture -- --ignored`.
#[test]
#[ignore = "reads mainnet and rewrites the fixture"]
fn refresh_fixture() {
    mainnet()
        .cache(FIXTURE)
        .refresh()
        .run(|fork| {
            let m = Mainnet::new(fork);
            for asset in m.deployed.assets().iter() {
                m.local.inspect(&asset);
                m.deployed.inspect(&asset);
            }
        })
        .unwrap();
}
