#![cfg(test)]
extern crate std;

use crate::*;
use demo_usd::{DemoUsd, DemoUsdClient, FAUCET_AMOUNT};
use mock_oracles::{MockRedStone, MockRedStoneClient, MockReflector, MockReflectorClient};
use price_guard::{AssetConfig, PriceGuard, PriceGuardClient, Source, SourceConfig};
use proptest::prelude::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    token::TokenClient,
    vec, Address, Env,
};

const T0: u64 = 1_800_000_000;
const ONE: i128 = 100_000_000_000_000; // $1 at 14 decimals
const LOCK: u64 = T0 + 300;
const RESOLVE: u64 = T0 + 600;
const WINDOW: u64 = 3600;

struct Setup<'a> {
    env: Env,
    market: PredictionMarketClient<'a>,
    token: TokenClient<'a>,
    demo: DemoUsdClient<'a>,
    reflector: MockReflectorClient<'a>,
    redstone: MockRedStoneClient<'a>,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().with_mut(|l| l.timestamp = T0);
    let admin = Address::generate(&env);
    let guard_id = env.register(PriceGuard, (admin,));
    let reflector_id = env.register(MockReflector, (14u32,));
    let redstone_id = env.register(MockRedStone, (8u64,));
    let token_id = env.register(DemoUsd, ());
    let guard = PriceGuardClient::new(&env, &guard_id);
    guard.add_asset(
        &symbol_short!("BTC"),
        &AssetConfig {
            sources: vec![
                &env,
                SourceConfig {
                    source: Source::Reflector(reflector_id.clone(), symbol_short!("BTC")),
                    max_age: 900,
                },
                SourceConfig {
                    source: Source::RedStone(redstone_id.clone()),
                    max_age: 3600,
                },
            ],
            min_sources: 2,
            max_spread_bps: 50,
        },
    );
    let config = Config {
        guard: guard_id,
        token: token_id.clone(),
        resolve_window: WINDOW,
        price_tolerance: 600,
        min_lock_gap: 60,
        max_horizon: 400 * 86_400,
    };
    let market_id = env.register(PredictionMarket, (config,));
    Setup {
        market: PredictionMarketClient::new(&env, &market_id),
        token: TokenClient::new(&env, &token_id),
        demo: DemoUsdClient::new(&env, &token_id),
        reflector: MockReflectorClient::new(&env, &reflector_id),
        redstone: MockRedStoneClient::new(&env, &redstone_id),
        env,
    }
}

impl<'a> Setup<'a> {
    fn user(&self) -> Address {
        let u = Address::generate(&self.env);
        self.demo.faucet(&u);
        u
    }
    fn at(&self, t: u64) {
        self.env.ledger().with_mut(|l| l.timestamp = t);
    }
    /// Both oracles report `price` (14 decimals) observed at `ts`.
    fn price(&self, price: i128, ts: u64) {
        self.reflector.set_price(&symbol_short!("BTC"), &price, &ts);
        self.redstone
            .set_price(&((price / 1_000_000) as u128), &(ts * 1000));
    }
    /// "Will BTC be above $50,000?"
    fn create(&self) -> u64 {
        let c = Address::generate(&self.env);
        self.market.create(
            &c,
            &symbol_short!("BTC"),
            &(50_000 * ONE),
            &Direction::Above,
            &LOCK,
            &RESOLVE,
        )
    }
}

#[test]
fn full_cycle_yes_wins() {
    let s = setup();
    let id = s.create();
    let (a, b, c) = (s.user(), s.user(), s.user());
    s.market.deposit(&a, &id, &Side::Yes, &300);
    s.market.deposit(&b, &id, &Side::No, &600);
    s.market.deposit(&c, &id, &Side::Yes, &100);
    let m = s.market.get_market(&id);
    assert_eq!((m.yes_pool, m.no_pool), (400, 600));
    assert_eq!(s.token.balance(&s.market.address), 1000);

    s.at(RESOLVE + 5);
    s.price(51_000 * ONE, RESOLVE);
    assert_eq!(s.market.resolve(&id), Status::ResolvedYes);
    let m = s.market.get_market(&id);
    assert_eq!(m.settle_price, 51_000 * ONE);
    assert_eq!(m.settle_sources, 2);

    assert_eq!(s.market.claimable(&id, &a), 750);
    assert_eq!(s.market.claim(&a, &id), 750); // 300 * 1000 / 400
    assert_eq!(s.market.claim(&c, &id), 250);
    assert_eq!(
        s.market.try_claim(&b, &id),
        Err(Ok(MarketError::NothingToClaim))
    );
    assert_eq!(
        s.market.try_claim(&a, &id),
        Err(Ok(MarketError::AlreadyClaimed))
    );
    assert_eq!(s.token.balance(&a), FAUCET_AMOUNT - 300 + 750);
    assert_eq!(s.token.balance(&s.market.address), 0);
}

#[test]
fn no_wins_and_dust_stays() {
    let s = setup();
    let id = s.create();
    let (a, b, c) = (s.user(), s.user(), s.user());
    s.market.deposit(&a, &id, &Side::Yes, &10);
    s.market.deposit(&b, &id, &Side::No, &1);
    s.market.deposit(&c, &id, &Side::No, &2);
    s.at(RESOLVE);
    s.price(49_000 * ONE, RESOLVE - 100);
    assert_eq!(s.market.resolve(&id), Status::ResolvedNo);
    assert_eq!(s.market.claim(&b, &id), 4); // 1 * 13 / 3 = 4.33
    assert_eq!(s.market.claim(&c, &id), 8); // 2 * 13 / 3 = 8.67
    assert_eq!(s.token.balance(&s.market.address), 1);
}

#[test]
fn threshold_exactly_is_no() {
    let s = setup();
    let id = s.create();
    s.market.deposit(&s.user(), &id, &Side::Yes, &10);
    s.market.deposit(&s.user(), &id, &Side::No, &10);
    s.at(RESOLVE);
    s.price(50_000 * ONE, RESOLVE);
    assert_eq!(s.market.resolve(&id), Status::ResolvedNo);
}

#[test]
fn create_refusals() {
    let s = setup();
    let c = Address::generate(&s.env);
    let btc = symbol_short!("BTC");
    let t = 50_000 * ONE;
    let r = |asset: &Symbol, thr: i128, lock: u64, res: u64| {
        s.market
            .try_create(&c, asset, &thr, &Direction::Above, &lock, &res)
    };
    assert_eq!(
        r(&symbol_short!("DOGE"), t, LOCK, RESOLVE),
        Err(Ok(MarketError::AssetNotConfigured))
    );
    assert_eq!(
        r(&btc, 0, LOCK, RESOLVE),
        Err(Ok(MarketError::InvalidThreshold))
    );
    assert_eq!(r(&btc, t, T0, RESOLVE), Err(Ok(MarketError::InvalidTimes))); // lock not in future
    assert_eq!(r(&btc, t, LOCK, LOCK), Err(Ok(MarketError::InvalidTimes))); // resolve == lock
    assert_eq!(
        r(&btc, t, LOCK, LOCK + 59),
        Err(Ok(MarketError::InvalidTimes))
    ); // gap < 60
    assert_eq!(
        r(&btc, t, LOCK, T0 + 401 * 86_400),
        Err(Ok(MarketError::InvalidTimes))
    ); // horizon
    assert_eq!(r(&btc, t, LOCK, LOCK + 60), Ok(Ok(0)));
    assert_eq!(s.market.market_count(), 1);
}

#[test]
fn deposit_refusals() {
    let s = setup();
    let id = s.create();
    let a = s.user();
    assert_eq!(
        s.market.try_deposit(&a, &id, &Side::Yes, &0),
        Err(Ok(MarketError::InvalidAmount))
    );
    assert_eq!(
        s.market.try_deposit(&a, &id, &Side::Yes, &-5),
        Err(Ok(MarketError::InvalidAmount))
    );
    assert_eq!(
        s.market.try_deposit(&a, &99, &Side::Yes, &5),
        Err(Ok(MarketError::MarketNotFound))
    );
    // More than the balance: the token transfer fails.
    assert!(s
        .market
        .try_deposit(&a, &id, &Side::Yes, &(FAUCET_AMOUNT + 1))
        .is_err());
    s.at(LOCK);
    assert_eq!(
        s.market.try_deposit(&a, &id, &Side::Yes, &5),
        Err(Ok(MarketError::MarketLocked))
    );
}

#[test]
fn resolve_refusals_and_window() {
    let s = setup();
    let id = s.create();
    s.market.deposit(&s.user(), &id, &Side::Yes, &10);
    s.market.deposit(&s.user(), &id, &Side::No, &10);
    s.at(RESOLVE - 1);
    assert_eq!(s.market.try_resolve(&id), Err(Ok(MarketError::TooEarly)));
    // Guard cannot answer: no prices yet.
    s.at(RESOLVE);
    assert_eq!(
        s.market.try_resolve(&id),
        Err(Ok(MarketError::GuardUnavailable))
    );
    // Prices older than resolve_time - tolerance are not used.
    s.price(51_000 * ONE, RESOLVE - 601);
    assert_eq!(
        s.market.try_resolve(&id),
        Err(Ok(MarketError::GuardUnavailable))
    );
    // void is refused while the window is open.
    assert_eq!(s.market.try_void(&id), Err(Ok(MarketError::WindowOpen)));
    s.at(RESOLVE + WINDOW);
    s.price(51_000 * ONE, RESOLVE + WINDOW);
    assert_eq!(
        s.market.try_resolve(&id),
        Err(Ok(MarketError::WindowClosed))
    );
    s.market.void(&id);
    assert_eq!(s.market.get_market(&id).status, Status::Void);
    assert_eq!(s.market.try_void(&id), Err(Ok(MarketError::NotOpen)));
    assert_eq!(s.market.try_resolve(&id), Err(Ok(MarketError::NotOpen)));
}

#[test]
fn guard_error_for_whole_window_refunds_everyone() {
    let s = setup();
    let id = s.create();
    let (a, b) = (s.user(), s.user());
    s.market.deposit(&a, &id, &Side::Yes, &70);
    s.market.deposit(&a, &id, &Side::No, &30);
    s.market.deposit(&b, &id, &Side::No, &50);
    // Sources straddle the threshold with a wide spread.
    s.at(RESOLVE + 10);
    s.reflector
        .set_price(&symbol_short!("BTC"), &(49_000 * ONE), &RESOLVE);
    s.redstone
        .set_price(&((51_000 * ONE / 1_000_000) as u128), &(RESOLVE * 1000));
    assert_eq!(
        s.market.try_resolve(&id),
        Err(Ok(MarketError::GuardUnavailable))
    );
    s.at(RESOLVE + WINDOW + 1);
    s.market.void(&id);
    assert_eq!(s.market.claim(&a, &id), 100);
    assert_eq!(s.market.claim(&b, &id), 50);
    assert_eq!(s.token.balance(&s.market.address), 0);
}

#[test]
fn depeg_with_wide_spread_still_resolves() {
    let s = setup();
    let c = Address::generate(&s.env);
    // Reuse BTC feeds as a stand-in: "below $50,000" with sources 2% apart.
    let id = s.market.create(
        &c,
        &symbol_short!("BTC"),
        &(50_000 * ONE),
        &Direction::Below,
        &LOCK,
        &RESOLVE,
    );
    s.market.deposit(&s.user(), &id, &Side::Yes, &10);
    s.market.deposit(&s.user(), &id, &Side::No, &10);
    s.at(RESOLVE);
    s.reflector
        .set_price(&symbol_short!("BTC"), &(45_000 * ONE), &RESOLVE);
    s.redstone
        .set_price(&((46_000 * ONE / 1_000_000) as u128), &(RESOLVE * 1000));
    assert_eq!(s.market.resolve(&id), Status::ResolvedYes);
}

#[test]
fn older_readings_count_when_one_is_recent() {
    // RedStone and Chainlink publish on deviation or heartbeat, so at resolve time
    // only Reflector may have a reading after resolve_time - tolerance.
    let s = setup();
    let id = s.create();
    s.market.deposit(&s.user(), &id, &Side::Yes, &10);
    s.market.deposit(&s.user(), &id, &Side::No, &10);
    s.at(RESOLVE + 30);
    s.reflector
        .set_price(&symbol_short!("BTC"), &(51_000 * ONE), &RESOLVE);
    s.redstone.set_price(
        &((51_100 * ONE / 1_000_000) as u128),
        &((RESOLVE - 1_800) * 1000),
    );
    assert_eq!(s.market.resolve(&id), Status::ResolvedYes);
    let m = s.market.get_market(&id);
    assert_eq!(m.settle_sources, 2);
    assert_eq!(m.settle_timestamp, RESOLVE - 1_800);
}

#[test]
fn empty_side_voids_on_resolve() {
    let s = setup();
    let id = s.create();
    let a = s.user();
    s.market.deposit(&a, &id, &Side::Yes, &40);
    s.at(RESOLVE);
    assert_eq!(s.market.resolve(&id), Status::Void);
    assert_eq!(s.market.claim(&a, &id), 40);
}

#[test]
fn claim_before_settlement_refused() {
    let s = setup();
    let id = s.create();
    let a = s.user();
    s.market.deposit(&a, &id, &Side::Yes, &40);
    assert_eq!(
        s.market.try_claim(&a, &id),
        Err(Ok(MarketError::NotSettled))
    );
    assert_eq!(s.market.claimable(&id, &a), 0);
}

#[test]
fn markets_pagination() {
    let s = setup();
    for _ in 0..3 {
        s.create();
    }
    assert_eq!(s.market.markets(&0, &10).len(), 3);
    assert_eq!(s.market.markets(&1, &1).get(0).unwrap().id, 1);
    assert_eq!(s.market.markets(&5, &10).len(), 0);
}

#[test]
#[should_panic]
fn deposit_requires_auth() {
    let s = setup();
    let id = s.create();
    let a = s.user();
    s.env.set_auths(&[]);
    s.market.deposit(&a, &id, &Side::Yes, &1);
}

// ------------------------------------------------------------------ property test

#[derive(Clone, Copy, Debug)]
enum Outcome {
    Yes,
    No,
    GuardDown,
}

fn outcome() -> impl Strategy<Value = Outcome> {
    prop_oneof![
        Just(Outcome::Yes),
        Just(Outcome::No),
        Just(Outcome::GuardDown)
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 64, ..ProptestConfig::default() })]

    /// For any set of deposits and any outcome: total claims never exceed the pool,
    /// a void market refunds exactly the stakes, dust is less than one unit per
    /// winner, and nobody can claim twice.
    #[test]
    fn claims_never_exceed_pool(
        deposits in prop::collection::vec((0usize..5, any::<bool>(), 1i128..=500_000_000), 1..20),
        outcome in outcome(),
    ) {
        let s = setup();
        let id = s.create();
        let users: std::vec::Vec<Address> = (0..5).map(|_| s.user()).collect();
        let mut staked = [0i128; 5];
        for (u, yes, amount) in &deposits {
            let side = if *yes { Side::Yes } else { Side::No };
            s.market.deposit(&users[*u], &id, &side, amount);
            staked[*u] += amount;
        }
        let m = s.market.get_market(&id);
        let pool = m.yes_pool + m.no_pool;

        s.at(RESOLVE);
        match outcome {
            Outcome::Yes => s.price(60_000 * ONE, RESOLVE),
            Outcome::No => s.price(40_000 * ONE, RESOLVE),
            Outcome::GuardDown => {}
        }
        let status = match s.market.try_resolve(&id) {
            Ok(Ok(st)) => st,
            _ => {
                s.at(RESOLVE + WINDOW);
                s.market.void(&id);
                Status::Void
            }
        };

        let mut paid = 0i128;
        let mut winners = 0i128;
        for (i, u) in users.iter().enumerate() {
            match s.market.try_claim(u, &id) {
                Ok(Ok(a)) => {
                    paid += a;
                    winners += 1;
                    if status == Status::Void {
                        prop_assert_eq!(a, staked[i]);
                    }
                    prop_assert_eq!(s.market.try_claim(u, &id), Err(Ok(MarketError::AlreadyClaimed)));
                }
                Err(Ok(MarketError::NothingToClaim)) => {}
                other => prop_assert!(false, "unexpected claim result {:?}", other),
            }
        }
        prop_assert!(paid <= pool);
        prop_assert_eq!(s.token.balance(&s.market.address), pool - paid);
        if status == Status::Void {
            prop_assert_eq!(paid, pool);
        } else {
            prop_assert!(pool - paid < winners.max(1));
        }
    }
}
