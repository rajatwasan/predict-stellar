//! Market: pooled yes/no price markets that resolve from the price guard, with no
//! human resolver.
//!
//! One contract holds every market, keyed by id. Anyone can create a market on an
//! asset the guard knows, stake on yes or no before `lock_time`, and call `resolve`
//! in the window after `resolve_time`. If the guard cannot answer for the whole
//! window, or either side has no stake, the market is void and every stake is
//! refunded. There is no admin and no upgrade function.
#![no_std]

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    Address, Env, Symbol, Vec,
};

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 120 * DAY_LEDGERS;
const MAX_PAGE: u32 = 50;

// ------------------------------------------------------------------ guard interface
// Mirrors price_guard's types; the wire format is what matters, not the Rust path.

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Direction {
    /// YES wins when price > threshold.
    Above,
    /// YES wins when price < threshold.
    Below,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Verdict {
    pub yes: bool,
    pub price: i128,
    pub timestamp: u64,
    pub sources: u32,
    pub unanimous: bool,
    pub wide_spread: bool,
}

#[contractclient(name = "GuardClient")]
#[allow(dead_code)]
trait Guard {
    fn is_configured(env: Env, asset: Symbol) -> bool;
    fn verdict(
        env: Env,
        asset: Symbol,
        threshold: i128,
        direction: Direction,
        not_before: u64,
    ) -> Verdict;
}

// ------------------------------------------------------------------ types

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub guard: Address,
    /// Stake token (USDC or the demo token).
    pub token: Address,
    /// Seconds after `resolve_time` in which `resolve` may be called.
    pub resolve_window: u64,
    /// Oracle readings older than `resolve_time - price_tolerance` are not used.
    pub price_tolerance: u64,
    /// Minimum seconds between `lock_time` and `resolve_time`.
    pub min_lock_gap: u64,
    /// Maximum seconds from creation to `resolve_time`.
    pub max_horizon: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Side {
    Yes,
    No,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Open,
    ResolvedYes,
    ResolvedNo,
    Void,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    pub id: u64,
    pub creator: Address,
    pub asset: Symbol,
    /// 14 decimals, as the guard reports prices.
    pub threshold: i128,
    pub direction: Direction,
    pub lock_time: u64,
    pub resolve_time: u64,
    pub yes_pool: i128,
    pub no_pool: i128,
    pub status: Status,
    /// Set on resolve: the guard's median price, its oldest reading and the number of
    /// sources used. Zero otherwise.
    pub settle_price: i128,
    pub settle_timestamp: u64,
    pub settle_sources: u32,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Position {
    pub yes: i128,
    pub no: i128,
    pub claimed: bool,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum MarketError {
    MarketNotFound = 1,
    AssetNotConfigured = 2,
    InvalidThreshold = 3,
    InvalidTimes = 4,
    InvalidAmount = 5,
    MarketLocked = 6,
    NotOpen = 7,
    TooEarly = 8,
    WindowClosed = 9,
    WindowOpen = 10,
    NotSettled = 11,
    NothingToClaim = 12,
    AlreadyClaimed = 13,
    /// The guard refused to answer (too few fresh sources, or they straddle the
    /// threshold with a wide spread). Try again later in the window.
    GuardUnavailable = 14,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config,
    Count,
    Market(u64),
    Position(u64, Address),
}

// ------------------------------------------------------------------ events

#[contractevent(topics = ["created"])]
pub struct Created {
    #[topic]
    pub id: u64,
    pub creator: Address,
    pub asset: Symbol,
    pub threshold: i128,
    pub direction: Direction,
    pub lock_time: u64,
    pub resolve_time: u64,
}

#[contractevent(topics = ["deposit"])]
pub struct Deposited {
    #[topic]
    pub id: u64,
    #[topic]
    pub user: Address,
    pub side: Side,
    pub amount: i128,
}

#[contractevent(topics = ["resolved"])]
pub struct Resolved {
    #[topic]
    pub id: u64,
    pub status: Status,
    pub price: i128,
    pub timestamp: u64,
    pub sources: u32,
    pub unanimous: bool,
    pub wide_spread: bool,
}

#[contractevent(topics = ["voided"])]
pub struct Voided {
    #[topic]
    pub id: u64,
    /// 0: a side had no stake; 1: no guard answer in the resolve window.
    pub reason: u32,
}

#[contractevent(topics = ["claimed"])]
pub struct Claimed {
    #[topic]
    pub id: u64,
    #[topic]
    pub user: Address,
    pub amount: i128,
}

// ------------------------------------------------------------------ contract

#[contract]
pub struct PredictionMarket;

#[contractimpl]
impl PredictionMarket {
    pub fn __constructor(env: Env, config: Config) {
        if config.resolve_window == 0 || config.max_horizon == 0 {
            panic!("invalid config");
        }
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::Count, &0u64);
        bump_instance(&env);
    }

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    /// Open a market. `threshold` uses 14 decimals. Times are unix seconds.
    pub fn create(
        env: Env,
        creator: Address,
        asset: Symbol,
        threshold: i128,
        direction: Direction,
        lock_time: u64,
        resolve_time: u64,
    ) -> Result<u64, MarketError> {
        creator.require_auth();
        let cfg = config(&env);
        let now = env.ledger().timestamp();
        if threshold <= 0 {
            return Err(MarketError::InvalidThreshold);
        }
        if lock_time <= now
            || resolve_time < lock_time.saturating_add(cfg.min_lock_gap)
            || resolve_time <= lock_time
            || resolve_time - now > cfg.max_horizon
        {
            return Err(MarketError::InvalidTimes);
        }
        if !GuardClient::new(&env, &cfg.guard).is_configured(&asset) {
            return Err(MarketError::AssetNotConfigured);
        }
        let id: u64 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        let market = Market {
            id,
            creator: creator.clone(),
            asset: asset.clone(),
            threshold,
            direction,
            lock_time,
            resolve_time,
            yes_pool: 0,
            no_pool: 0,
            status: Status::Open,
            settle_price: 0,
            settle_timestamp: 0,
            settle_sources: 0,
        };
        save_market(&env, &market);
        env.storage().instance().set(&DataKey::Count, &(id + 1));
        bump_instance(&env);
        Created {
            id,
            creator,
            asset,
            threshold,
            direction,
            lock_time,
            resolve_time,
        }
        .publish(&env);
        Ok(id)
    }

    /// Stake `amount` of the stake token on `side`, before `lock_time`.
    pub fn deposit(
        env: Env,
        user: Address,
        id: u64,
        side: Side,
        amount: i128,
    ) -> Result<(), MarketError> {
        user.require_auth();
        if amount <= 0 {
            return Err(MarketError::InvalidAmount);
        }
        let mut m = load_market(&env, id)?;
        if m.status != Status::Open {
            return Err(MarketError::NotOpen);
        }
        if env.ledger().timestamp() >= m.lock_time {
            return Err(MarketError::MarketLocked);
        }
        let cfg = config(&env);
        token::TokenClient::new(&env, &cfg.token).transfer(
            &user,
            env.current_contract_address(),
            &amount,
        );
        let mut p = load_position(&env, id, &user);
        match side {
            Side::Yes => {
                m.yes_pool += amount;
                p.yes += amount;
            }
            Side::No => {
                m.no_pool += amount;
                p.no += amount;
            }
        }
        save_market(&env, &m);
        save_position(&env, id, &user, &p);
        Deposited {
            id,
            user,
            side,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Settle a market from the guard. Anyone may call it from `resolve_time` until
    /// the window closes. A market with an empty side is voided instead. If the guard
    /// refuses, the call fails with `GuardUnavailable` and nothing changes.
    pub fn resolve(env: Env, id: u64) -> Result<Status, MarketError> {
        let mut m = load_market(&env, id)?;
        if m.status != Status::Open {
            return Err(MarketError::NotOpen);
        }
        let cfg = config(&env);
        let now = env.ledger().timestamp();
        if now < m.resolve_time {
            return Err(MarketError::TooEarly);
        }
        if now >= m.resolve_time.saturating_add(cfg.resolve_window) {
            return Err(MarketError::WindowClosed);
        }
        if m.yes_pool == 0 || m.no_pool == 0 {
            m.status = Status::Void;
            save_market(&env, &m);
            Voided { id, reason: 0 }.publish(&env);
            return Ok(Status::Void);
        }
        let not_before = m.resolve_time.saturating_sub(cfg.price_tolerance);
        let guard = GuardClient::new(&env, &cfg.guard);
        let v = match guard.try_verdict(&m.asset, &m.threshold, &m.direction, &not_before) {
            Ok(Ok(v)) => v,
            _ => return Err(MarketError::GuardUnavailable),
        };
        m.status = if v.yes {
            Status::ResolvedYes
        } else {
            Status::ResolvedNo
        };
        m.settle_price = v.price;
        m.settle_timestamp = v.timestamp;
        m.settle_sources = v.sources;
        save_market(&env, &m);
        Resolved {
            id,
            status: m.status,
            price: v.price,
            timestamp: v.timestamp,
            sources: v.sources,
            unanimous: v.unanimous,
            wide_spread: v.wide_spread,
        }
        .publish(&env);
        Ok(m.status)
    }

    /// Mark a market refundable once its resolve window has passed without an outcome.
    pub fn void(env: Env, id: u64) -> Result<(), MarketError> {
        let mut m = load_market(&env, id)?;
        if m.status != Status::Open {
            return Err(MarketError::NotOpen);
        }
        let cfg = config(&env);
        if env.ledger().timestamp() < m.resolve_time.saturating_add(cfg.resolve_window) {
            return Err(MarketError::WindowOpen);
        }
        m.status = Status::Void;
        save_market(&env, &m);
        Voided { id, reason: 1 }.publish(&env);
        Ok(())
    }

    /// Pay out winnings, or refund the stake of a void market. Returns the amount paid.
    pub fn claim(env: Env, user: Address, id: u64) -> Result<i128, MarketError> {
        user.require_auth();
        let m = load_market(&env, id)?;
        let mut p = load_position(&env, id, &user);
        if p.claimed {
            return Err(MarketError::AlreadyClaimed);
        }
        let amount = payout(&m, &p)?;
        if amount == 0 {
            return Err(MarketError::NothingToClaim);
        }
        p.claimed = true;
        save_position(&env, id, &user, &p);
        let cfg = config(&env);
        token::TokenClient::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &user,
            &amount,
        );
        Claimed { id, user, amount }.publish(&env);
        Ok(amount)
    }

    // -------------------------------------------------------------- views

    pub fn market_count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }

    pub fn get_market(env: Env, id: u64) -> Result<Market, MarketError> {
        load_market(&env, id)
    }

    /// Up to 50 markets starting at `start`, in id order.
    pub fn markets(env: Env, start: u64, limit: u32) -> Vec<Market> {
        let count = Self::market_count(env.clone());
        let mut out = Vec::new(&env);
        let mut id = start;
        while id < count && out.len() < limit.min(MAX_PAGE) {
            if let Some(m) = env.storage().persistent().get(&DataKey::Market(id)) {
                out.push_back(m);
            }
            id += 1;
        }
        out
    }

    pub fn get_position(env: Env, id: u64, user: Address) -> Position {
        load_position(&env, id, &user)
    }

    /// What `claim` would pay now; 0 when nothing is due.
    pub fn claimable(env: Env, id: u64, user: Address) -> i128 {
        let p = load_position(&env, id, &user);
        match load_market(&env, id) {
            Ok(m) if !p.claimed => payout(&m, &p).unwrap_or(0),
            _ => 0,
        }
    }
}

/// Winners get `stake * total_pool / winning_pool`, rounded down; the dust stays in
/// the contract. Void markets refund both stakes.
pub fn payout(m: &Market, p: &Position) -> Result<i128, MarketError> {
    let total = m.yes_pool + m.no_pool;
    match m.status {
        Status::Open => Err(MarketError::NotSettled),
        Status::Void => Ok(p.yes + p.no),
        Status::ResolvedYes => Ok(share(p.yes, total, m.yes_pool)),
        Status::ResolvedNo => Ok(share(p.no, total, m.no_pool)),
    }
}

fn share(stake: i128, total: i128, winning_pool: i128) -> i128 {
    if stake == 0 || winning_pool == 0 {
        return 0;
    }
    // i128 holds stake * total for any realistic supply (7-decimal tokens up to 10^15
    // units each); checked so an absurd value fails loudly instead of wrapping.
    stake.checked_mul(total).expect("overflow") / winning_pool
}

fn config(env: &Env) -> Config {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn load_market(env: &Env, id: u64) -> Result<Market, MarketError> {
    let key = DataKey::Market(id);
    let m = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(MarketError::MarketNotFound)?;
    Ok(m)
}

fn save_market(env: &Env, m: &Market) {
    let key = DataKey::Market(m.id);
    env.storage().persistent().set(&key, m);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    bump_instance(env);
}

fn load_position(env: &Env, id: u64, user: &Address) -> Position {
    env.storage()
        .persistent()
        .get(&DataKey::Position(id, user.clone()))
        .unwrap_or_default()
}

fn save_position(env: &Env, id: u64, user: &Address, p: &Position) {
    let key = DataKey::Position(id, user.clone());
    env.storage().persistent().set(&key, p);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}
