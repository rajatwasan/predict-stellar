//! Price guard: answers "what is the price of this asset, and can it be trusted?"
//!
//! It reads up to five oracle sources per asset (Reflector, RedStone, Chainlink on
//! testnet), drops sources that fail or are stale, and returns the median scaled to
//! 14 decimals. It refuses to answer when too few sources are fresh or when the
//! sources disagree by more than the configured spread.
//!
//! The only admin power is `add_asset`, which is add-only: once an asset's sources are
//! set they can never be changed, so the admin cannot steer the outcome of a market
//! that already exists.
#![no_std]

mod adapters;
#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env,
    Symbol, Vec,
};

/// Every price the guard returns uses this many decimals.
pub const DECIMALS: u32 = 14;
/// At most this many sources per asset.
pub const MAX_SOURCES: u32 = 5;
const BPS: i128 = 10_000;

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 120 * DAY_LEDGERS;

/// Where a price comes from. Each variant matches the interface that provider
/// deploys on Stellar testnet (checked against the live contracts, December 2026).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Source {
    /// SEP-40 oracle (Reflector): `lastprice(Asset::Other(symbol))`, `decimals()`.
    Reflector(Address, Symbol),
    /// RedStone per-asset feed contract: `read_price_data()`, `decimals()`.
    RedStone(Address),
    /// Chainlink data feeds proxy: `latest_round(data_id, decimals)`.
    Chainlink(Address, BytesN<32>),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceConfig {
    pub source: Source,
    /// Oldest acceptable reading for this source, in seconds. Set per source because
    /// providers update at very different rates.
    pub max_age: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssetConfig {
    pub sources: Vec<SourceConfig>,
    /// Fewest fresh sources needed to answer.
    pub min_sources: u32,
    /// Widest allowed spread between the highest and lowest fresh price, in basis
    /// points of the median.
    pub max_spread_bps: u32,
}

/// The guard's answer to `price`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    /// Median price, 14 decimals.
    pub price: i128,
    /// Timestamp of the oldest reading used, in seconds.
    pub timestamp: u64,
    /// Number of sources used.
    pub sources: u32,
}

/// One source's reading, for display and debugging.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceReading {
    pub source: Source,
    /// False when the oracle call failed or returned no price.
    pub ok: bool,
    /// True when `ok` and the reading is within the source's `max_age`.
    pub fresh: bool,
    /// Price at 14 decimals, 0 when not ok.
    pub price: i128,
    /// Reading time in seconds, 0 when not ok.
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Direction {
    /// YES wins when price > threshold.
    Above,
    /// YES wins when price < threshold.
    Below,
}

/// The guard's answer to `verdict`: which side of a threshold the price is on.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Verdict {
    /// True when the condition (price above/below threshold) holds.
    pub yes: bool,
    /// Median of the fresh readings, 14 decimals.
    pub price: i128,
    /// Oldest reading used, seconds.
    pub timestamp: u64,
    pub sources: u32,
    /// True when every fresh source is on the same side of the threshold.
    pub unanimous: bool,
    /// True when the spread was wider than allowed and the answer stands only because
    /// the sources were unanimous.
    pub wide_spread: bool,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardError {
    NotEnoughSources = 1,
    SpreadTooWide = 2,
    AssetNotConfigured = 3,
    AlreadyConfigured = 4,
    InvalidConfig = 5,
    /// No fresh reading was taken at or after `not_before`.
    NoRecentReading = 6,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Assets,
    Asset(Symbol),
}

#[contractevent(topics = ["asset_added"])]
pub struct AssetAdded {
    #[topic]
    pub asset: Symbol,
    pub sources: u32,
    pub min_sources: u32,
    pub max_spread_bps: u32,
}

#[contract]
pub struct PriceGuard;

#[contractimpl]
impl PriceGuard {
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::Assets, &Vec::<Symbol>::new(&env));
        bump_instance(&env);
    }

    /// Configure an asset. Admin only, and add-only: an asset can never be changed.
    pub fn add_asset(env: Env, asset: Symbol, config: AssetConfig) -> Result<(), GuardError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        let key = DataKey::Asset(asset.clone());
        if env.storage().persistent().has(&key) {
            return Err(GuardError::AlreadyConfigured);
        }
        let n = config.sources.len();
        if n == 0
            || n > MAX_SOURCES
            || config.min_sources == 0
            || config.min_sources > n
            || config.max_spread_bps == 0
            || config.max_spread_bps > BPS as u32
        {
            return Err(GuardError::InvalidConfig);
        }
        for s in config.sources.iter() {
            if s.max_age == 0 {
                return Err(GuardError::InvalidConfig);
            }
        }
        env.storage().persistent().set(&key, &config);
        bump_persistent(&env, &key);
        let mut assets: Vec<Symbol> = env.storage().instance().get(&DataKey::Assets).unwrap();
        assets.push_back(asset.clone());
        env.storage().instance().set(&DataKey::Assets, &assets);
        bump_instance(&env);
        AssetAdded {
            asset,
            sources: n,
            min_sources: config.min_sources,
            max_spread_bps: config.max_spread_bps,
        }
        .publish(&env);
        Ok(())
    }

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    pub fn assets(env: Env) -> Vec<Symbol> {
        env.storage().instance().get(&DataKey::Assets).unwrap()
    }

    pub fn is_configured(env: Env, asset: Symbol) -> bool {
        env.storage().persistent().has(&DataKey::Asset(asset))
    }

    pub fn asset_config(env: Env, asset: Symbol) -> Result<AssetConfig, GuardError> {
        load_config(&env, &asset)
    }

    /// Every source's current reading, fresh or not. For display.
    pub fn readings(env: Env, asset: Symbol) -> Result<Vec<SourceReading>, GuardError> {
        let config = load_config(&env, &asset)?;
        Ok(read_all(&env, &config))
    }

    /// Median of the fresh sources at 14 decimals, refusing when too few are fresh or
    /// they disagree by more than the allowed spread.
    pub fn price(env: Env, asset: Symbol) -> Result<PriceData, GuardError> {
        let config = load_config(&env, &asset)?;
        let fresh = fresh_readings(&env, &config)?;
        let (median, oldest) = median_and_oldest(&fresh);
        if spread_bps(&fresh, median) > config.max_spread_bps as i128 {
            return Err(GuardError::SpreadTooWide);
        }
        Ok(PriceData {
            price: median,
            timestamp: oldest,
            sources: fresh.len(),
        })
    }

    /// Which side of `threshold` the price is on.
    ///
    /// Every reading used must be within its source's `max_age`, and at least one
    /// must be taken at or after `not_before` (seconds). Push oracles publish on
    /// deviation or on a heartbeat, so an older timestamp means "has not moved past
    /// the oracle's deviation threshold"; the recent reading anchors the answer to
    /// the resolve time and the spread check makes the older readings agree with it.
    ///
    /// When sources disagree by more than the allowed spread the guard still answers
    /// if every fresh source is on the same side of the threshold, because the outcome
    /// does not depend on which source is right. This matters for depeg markets, where
    /// sources diverge exactly when the event happens. It refuses only when the sources
    /// straddle the threshold.
    pub fn verdict(
        env: Env,
        asset: Symbol,
        threshold: i128,
        direction: Direction,
        not_before: u64,
    ) -> Result<Verdict, GuardError> {
        let config = load_config(&env, &asset)?;
        let fresh = fresh_readings(&env, &config)?;
        if !fresh.iter().any(|r| r.timestamp >= not_before) {
            return Err(GuardError::NoRecentReading);
        }
        let (median, oldest) = median_and_oldest(&fresh);
        let mut yes_count = 0u32;
        for r in fresh.iter() {
            if condition(r.price, threshold, direction) {
                yes_count += 1;
            }
        }
        let unanimous = yes_count == 0 || yes_count == fresh.len();
        let wide = spread_bps(&fresh, median) > config.max_spread_bps as i128;
        if wide && !unanimous {
            return Err(GuardError::SpreadTooWide);
        }
        Ok(Verdict {
            yes: condition(median, threshold, direction),
            price: median,
            timestamp: oldest,
            sources: fresh.len(),
            unanimous,
            wide_spread: wide,
        })
    }
}

/// Strict comparison: a price exactly at the threshold is NO for both directions.
pub fn condition(price: i128, threshold: i128, direction: Direction) -> bool {
    match direction {
        Direction::Above => price > threshold,
        Direction::Below => price < threshold,
    }
}

fn load_config(env: &Env, asset: &Symbol) -> Result<AssetConfig, GuardError> {
    let key = DataKey::Asset(asset.clone());
    let config = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(GuardError::AssetNotConfigured)?;
    bump_persistent(env, &key);
    bump_instance(env);
    Ok(config)
}

fn read_all(env: &Env, config: &AssetConfig) -> Vec<SourceReading> {
    let now = env.ledger().timestamp();
    let mut out = Vec::new(env);
    for sc in config.sources.iter() {
        let reading = adapters::read(env, &sc.source);
        let r = match reading {
            Some((price, ts)) => {
                // A reading from the future (clock skew) counts as age 0.
                let age = now.saturating_sub(ts);
                SourceReading {
                    source: sc.source.clone(),
                    ok: true,
                    fresh: age <= sc.max_age,
                    price,
                    timestamp: ts,
                }
            }
            None => SourceReading {
                source: sc.source.clone(),
                ok: false,
                fresh: false,
                price: 0,
                timestamp: 0,
            },
        };
        out.push_back(r);
    }
    out
}

fn fresh_readings(env: &Env, config: &AssetConfig) -> Result<Vec<SourceReading>, GuardError> {
    let mut fresh = Vec::new(env);
    for r in read_all(env, config).iter() {
        if r.fresh {
            fresh.push_back(r);
        }
    }
    if fresh.len() < config.min_sources || fresh.is_empty() {
        return Err(GuardError::NotEnoughSources);
    }
    Ok(fresh)
}

/// Median (mean of the two middle values for an even count, rounded down) and the
/// oldest timestamp. `readings` must not be empty.
fn median_and_oldest(readings: &Vec<SourceReading>) -> (i128, u64) {
    let n = readings.len();
    // Insertion sort into a fixed array: n <= MAX_SOURCES.
    let mut prices = [0i128; MAX_SOURCES as usize];
    let mut oldest = u64::MAX;
    for (i, r) in readings.iter().enumerate() {
        let mut j = i;
        while j > 0 && prices[j - 1] > r.price {
            prices[j] = prices[j - 1];
            j -= 1;
        }
        prices[j] = r.price;
        if r.timestamp < oldest {
            oldest = r.timestamp;
        }
    }
    let n = n as usize;
    let median = if n % 2 == 1 {
        prices[n / 2]
    } else {
        let (a, b) = (prices[n / 2 - 1], prices[n / 2]);
        a / 2 + b / 2 + (a % 2 + b % 2) / 2
    };
    (median, oldest)
}

fn spread_bps(readings: &Vec<SourceReading>, median: i128) -> i128 {
    let mut lo = i128::MAX;
    let mut hi = i128::MIN;
    for r in readings.iter() {
        lo = lo.min(r.price);
        hi = hi.max(r.price);
    }
    if median <= 0 {
        return i128::MAX;
    }
    (hi - lo).saturating_mul(BPS) / median
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bump_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}
