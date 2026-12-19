#![cfg(test)]
extern crate std;

use crate::*;
use mock_oracles::{
    MockChainlink, MockChainlinkClient, MockRedStone, MockRedStoneClient, MockReflector,
    MockReflectorClient,
};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    vec, Address, BytesN, Env,
};

const NOW: u64 = 1_800_000_000;
/// $1.00 at 14 decimals.
const ONE: i128 = 100_000_000_000_000;

struct Setup<'a> {
    env: Env,
    guard: PriceGuardClient<'a>,
    reflector: MockReflectorClient<'a>,
    redstone: MockRedStoneClient<'a>,
    chainlink: MockChainlinkClient<'a>,
    data_id: BytesN<32>,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = NOW);
    let admin = Address::generate(&env);
    let guard_id = env.register(PriceGuard, (admin,));
    let reflector_id = env.register(MockReflector, (14u32,));
    let redstone_id = env.register(MockRedStone, (8u64,));
    let chainlink_id = env.register(MockChainlink, ());
    let data_id = BytesN::from_array(&env, &[7u8; 32]);
    let guard = PriceGuardClient::new(&env, &guard_id);
    let s = Setup {
        reflector: MockReflectorClient::new(&env, &reflector_id),
        redstone: MockRedStoneClient::new(&env, &redstone_id),
        chainlink: MockChainlinkClient::new(&env, &chainlink_id),
        guard,
        data_id,
        env,
    };
    s
}

fn three_sources(s: &Setup, max_age: u64) -> AssetConfig {
    let env = &s.env;
    AssetConfig {
        sources: vec![
            env,
            SourceConfig {
                source: Source::Reflector(s.reflector.address.clone(), symbol_short!("USDE")),
                max_age,
            },
            SourceConfig {
                source: Source::RedStone(s.redstone.address.clone()),
                max_age,
            },
            SourceConfig {
                source: Source::Chainlink(s.chainlink.address.clone(), s.data_id.clone()),
                max_age,
            },
        ],
        min_sources: 2,
        max_spread_bps: 50,
    }
}

/// Set all three prices, given at 14 decimals, with ages in seconds.
fn set_prices(s: &Setup, p: [i128; 3], age: [u64; 3]) {
    s.reflector
        .set_price(&symbol_short!("USDE"), &p[0], &(NOW - age[0]));
    // RedStone: 8 decimals, milliseconds.
    s.redstone
        .set_price(&((p[1] / 1_000_000) as u128), &((NOW - age[1]) * 1000));
    // Chainlink: 18 decimals in storage.
    s.chainlink
        .set_round(&s.data_id, &(p[2] * 10_000), &(NOW - age[2]));
}

fn configured<'a>() -> Setup<'a> {
    let s = setup();
    s.guard
        .add_asset(&symbol_short!("USDE"), &three_sources(&s, 600));
    s
}

#[test]
fn median_of_three_with_mixed_decimals_and_units() {
    let s = configured();
    set_prices(&s, [ONE, ONE + ONE / 1000, ONE - ONE / 1000], [10, 20, 30]);
    let p = s.guard.price(&symbol_short!("USDE"));
    assert_eq!(p.price, ONE);
    assert_eq!(p.sources, 3);
    assert_eq!(p.timestamp, NOW - 30);
}

#[test]
fn mean_of_two_when_one_source_is_stale() {
    let s = configured();
    set_prices(&s, [ONE, ONE + ONE / 500, ONE / 2], [10, 20, 601]);
    let p = s.guard.price(&symbol_short!("USDE"));
    assert_eq!(p.sources, 2);
    assert_eq!(p.price, ONE + ONE / 1000);
}

#[test]
fn per_source_max_age() {
    let s = setup();
    let mut cfg = three_sources(&s, 600);
    // RedStone gets a full day.
    let mut rs = cfg.sources.get(1).unwrap();
    rs.max_age = 86_400;
    cfg.sources.set(1, rs);
    s.guard.add_asset(&symbol_short!("USDE"), &cfg);
    set_prices(&s, [ONE, ONE, ONE], [10, 50_000, 5_000]);
    assert_eq!(s.guard.price(&symbol_short!("USDE")).sources, 2);
}

#[test]
fn not_enough_sources() {
    let s = configured();
    set_prices(&s, [ONE, ONE, ONE], [10, 700, 700]);
    assert_eq!(
        s.guard.try_price(&symbol_short!("USDE")),
        Err(Ok(GuardError::NotEnoughSources))
    );
}

#[test]
fn failing_and_missing_sources_are_skipped() {
    let s = configured();
    set_prices(&s, [ONE, ONE, ONE], [10, 10, 10]);
    s.redstone.set_fail(&true);
    assert_eq!(s.guard.price(&symbol_short!("USDE")).sources, 2);
    // A trapping oracle (reflector mock panics) is also skipped.
    s.reflector.set_fail(&true);
    assert_eq!(
        s.guard.try_price(&symbol_short!("USDE")),
        Err(Ok(GuardError::NotEnoughSources))
    );
    s.reflector.set_fail(&false);
    s.reflector.clear(&symbol_short!("USDE"));
    assert_eq!(
        s.guard.try_price(&symbol_short!("USDE")),
        Err(Ok(GuardError::NotEnoughSources))
    );
}

#[test]
fn spread_too_wide() {
    let s = configured();
    // 1% apart, limit is 0.5%.
    set_prices(&s, [ONE, ONE + ONE / 100, ONE], [10, 10, 10]);
    assert_eq!(
        s.guard.try_price(&symbol_short!("USDE")),
        Err(Ok(GuardError::SpreadTooWide))
    );
    // Exactly at the limit is accepted.
    set_prices(&s, [ONE, ONE + ONE / 200, ONE], [10, 10, 10]);
    assert!(s.guard.try_price(&symbol_short!("USDE")).is_ok());
}

#[test]
fn unknown_asset() {
    let s = configured();
    assert_eq!(
        s.guard.try_price(&symbol_short!("XYZ")),
        Err(Ok(GuardError::AssetNotConfigured))
    );
    assert!(!s.guard.is_configured(&symbol_short!("XYZ")));
    assert!(s.guard.is_configured(&symbol_short!("USDE")));
}

#[test]
fn config_is_add_only() {
    let s = configured();
    let cfg = three_sources(&s, 600);
    assert_eq!(
        s.guard.try_add_asset(&symbol_short!("USDE"), &cfg),
        Err(Ok(GuardError::AlreadyConfigured))
    );
    assert_eq!(s.guard.assets(), vec![&s.env, symbol_short!("USDE")]);
}

#[test]
fn invalid_configs_rejected() {
    let s = setup();
    let base = three_sources(&s, 600);
    let mut c = base.clone();
    c.min_sources = 4;
    assert_eq!(
        s.guard.try_add_asset(&symbol_short!("A"), &c),
        Err(Ok(GuardError::InvalidConfig))
    );
    let mut c = base.clone();
    c.min_sources = 0;
    assert_eq!(
        s.guard.try_add_asset(&symbol_short!("A"), &c),
        Err(Ok(GuardError::InvalidConfig))
    );
    let mut c = base.clone();
    c.max_spread_bps = 0;
    assert_eq!(
        s.guard.try_add_asset(&symbol_short!("A"), &c),
        Err(Ok(GuardError::InvalidConfig))
    );
    let mut c = base.clone();
    c.sources = vec![&s.env];
    assert_eq!(
        s.guard.try_add_asset(&symbol_short!("A"), &c),
        Err(Ok(GuardError::InvalidConfig))
    );
    let mut c = base.clone();
    let mut first = c.sources.get(0).unwrap();
    first.max_age = 0;
    c.sources.set(0, first);
    assert_eq!(
        s.guard.try_add_asset(&symbol_short!("A"), &c),
        Err(Ok(GuardError::InvalidConfig))
    );
}

#[test]
#[should_panic]
fn add_asset_requires_admin_auth() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let guard_id = env.register(PriceGuard, (admin,));
    let guard = PriceGuardClient::new(&env, &guard_id);
    let cfg = AssetConfig {
        sources: vec![
            &env,
            SourceConfig {
                source: Source::RedStone(Address::generate(&env)),
                max_age: 60,
            },
        ],
        min_sources: 1,
        max_spread_bps: 50,
    };
    guard.add_asset(&symbol_short!("A"), &cfg);
}

#[test]
fn verdict_within_spread() {
    let s = configured();
    let t = ONE * 99 / 100; // $0.99
    set_prices(
        &s,
        [ONE * 985 / 1000, ONE * 986 / 1000, ONE * 987 / 1000],
        [10, 10, 10],
    );
    let v = s
        .guard
        .verdict(&symbol_short!("USDE"), &t, &Direction::Below, &0);
    assert!(v.yes && v.unanimous && !v.wide_spread);
    let v = s
        .guard
        .verdict(&symbol_short!("USDE"), &t, &Direction::Above, &0);
    assert!(!v.yes);
}

#[test]
fn verdict_answers_wide_spread_when_unanimous() {
    // A depeg: sources disagree by several percent but all are below $0.99.
    let s = configured();
    let t = ONE * 99 / 100;
    set_prices(
        &s,
        [ONE * 90 / 100, ONE * 95 / 100, ONE * 97 / 100],
        [10, 10, 10],
    );
    assert_eq!(
        s.guard.try_price(&symbol_short!("USDE")),
        Err(Ok(GuardError::SpreadTooWide))
    );
    let v = s
        .guard
        .verdict(&symbol_short!("USDE"), &t, &Direction::Below, &0);
    assert!(v.yes && v.unanimous && v.wide_spread);
    assert_eq!(v.price, ONE * 95 / 100);
}

#[test]
fn verdict_refuses_wide_spread_straddling_threshold() {
    let s = configured();
    let t = ONE * 99 / 100;
    set_prices(&s, [ONE * 95 / 100, ONE * 98 / 100, ONE], [10, 10, 10]);
    assert_eq!(
        s.guard
            .try_verdict(&symbol_short!("USDE"), &t, &Direction::Below, &0),
        Err(Ok(GuardError::SpreadTooWide))
    );
}

#[test]
fn verdict_threshold_is_strict() {
    let s = configured();
    set_prices(&s, [ONE, ONE, ONE], [10, 10, 10]);
    assert!(
        !s.guard
            .verdict(&symbol_short!("USDE"), &ONE, &Direction::Below, &0)
            .yes
    );
    assert!(
        !s.guard
            .verdict(&symbol_short!("USDE"), &ONE, &Direction::Above, &0)
            .yes
    );
}

#[test]
fn verdict_needs_one_reading_after_not_before() {
    let s = configured();
    set_prices(&s, [ONE, ONE, ONE], [10, 100, 300]);
    // No reading at or after NOW - 5.
    assert_eq!(
        s.guard
            .try_verdict(&symbol_short!("USDE"), &ONE, &Direction::Below, &(NOW - 5)),
        Err(Ok(GuardError::NoRecentReading))
    );
    // One recent reading anchors the answer; older ones within max_age still count.
    let v = s
        .guard
        .verdict(&symbol_short!("USDE"), &ONE, &Direction::Below, &(NOW - 50));
    assert_eq!(v.sources, 3);
    assert_eq!(v.timestamp, NOW - 300);
}

#[test]
fn readings_reports_every_source() {
    let s = configured();
    set_prices(&s, [ONE, ONE, ONE], [10, 10, 9_999]);
    s.redstone.set_fail(&true);
    let r = s.guard.readings(&symbol_short!("USDE"));
    assert_eq!(r.len(), 3);
    assert!(r.get(0).unwrap().fresh);
    assert!(!r.get(1).unwrap().ok);
    let cl = r.get(2).unwrap();
    assert!(cl.ok && !cl.fresh && cl.price == ONE);
}

#[test]
fn scale_rescales() {
    assert_eq!(adapters::scale(123, 14), Some(123));
    assert_eq!(adapters::scale(123, 8), Some(123_000_000));
    assert_eq!(adapters::scale(123_456_789, 18), Some(12_345));
    assert_eq!(adapters::scale(i128::MAX, 0), None);
}
