//! One adapter per oracle interface. Each returns `(price at 14 decimals, timestamp in
//! seconds)`, or `None` when the oracle call fails, traps or returns no usable price.
//! A failing source never fails the guard; it only stops counting as a source.
//!
//! Interfaces were read from the live testnet contracts (December 2026):
//! - Reflector `lastprice(Asset) -> Option<PriceData{price: i128, timestamp: u64}>`,
//!   `decimals() -> u32`, timestamps in seconds.
//! - RedStone feed `read_price_data() -> Result<PriceData{package_timestamp: u64,
//!   price: U256, write_timestamp: u64}, Error>`, `decimals() -> u64`, timestamps in
//!   milliseconds.
//! - Chainlink proxy `latest_round(data_id: BytesN<32>, decimals: u32) ->
//!   Result<Round{answer: I256, round_id: u64, timestamp: u64}, ProxyReadError>`; the
//!   proxy scales the answer to the decimals asked for.

use crate::{Source, DECIMALS};
use soroban_sdk::{
    contracttype, symbol_short, vec, Address, BytesN, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
    I256, U256,
};

#[contracttype]
#[derive(Clone)]
enum ReflectorAsset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone)]
struct ReflectorPrice {
    price: i128,
    timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
struct RedStonePrice {
    package_timestamp: u64,
    price: U256,
    write_timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
struct ChainlinkRound {
    answer: I256,
    round_id: u64,
    timestamp: u64,
}

pub fn read(env: &Env, source: &Source) -> Option<(i128, u64)> {
    let (price, ts) = match source {
        Source::Reflector(addr, symbol) => reflector(env, addr, symbol)?,
        Source::RedStone(addr) => redstone(env, addr)?,
        Source::Chainlink(addr, data_id) => chainlink(env, addr, data_id)?,
    };
    if price <= 0 || ts == 0 {
        return None;
    }
    Some((price, normalize_ts(ts)))
}

/// Accept timestamps in seconds or milliseconds. A seconds timestamp will not reach
/// 10^11 until the year 5138.
fn normalize_ts(ts: u64) -> u64 {
    if ts >= 100_000_000_000 {
        ts / 1000
    } else {
        ts
    }
}

fn call<T: TryFromVal<Env, Val>>(
    env: &Env,
    addr: &Address,
    func: Symbol,
    args: Vec<Val>,
) -> Option<T> {
    match env.try_invoke_contract::<T, soroban_sdk::Error>(addr, &func, args) {
        Ok(Ok(v)) => Some(v),
        _ => None,
    }
}

fn reflector(env: &Env, addr: &Address, symbol: &Symbol) -> Option<(i128, u64)> {
    let decimals: u32 = call(env, addr, symbol_short!("decimals"), vec![env])?;
    let asset = ReflectorAsset::Other(symbol.clone());
    let data: Option<ReflectorPrice> = call(
        env,
        addr,
        symbol_short!("lastprice"),
        vec![env, asset.into_val(env)],
    )?;
    let data = data?;
    Some((scale(data.price, decimals)?, data.timestamp))
}

fn redstone(env: &Env, addr: &Address) -> Option<(i128, u64)> {
    let decimals: u64 = call(env, addr, symbol_short!("decimals"), vec![env])?;
    let data: RedStonePrice = call(env, addr, Symbol::new(env, "read_price_data"), vec![env])?;
    let raw: u128 = data.price.to_u128()?;
    let raw: i128 = i128::try_from(raw).ok()?;
    let decimals: u32 = u32::try_from(decimals).ok()?;
    Some((scale(raw, decimals)?, data.package_timestamp))
}

fn chainlink(env: &Env, addr: &Address, data_id: &BytesN<32>) -> Option<(i128, u64)> {
    let round: ChainlinkRound = call(
        env,
        addr,
        Symbol::new(env, "latest_round"),
        vec![env, data_id.into_val(env), DECIMALS.into_val(env)],
    )?;
    Some((round.answer.to_i128()?, round.timestamp))
}

/// Rescale a price from `decimals` to 14 decimals. Rounds down when reducing.
pub fn scale(price: i128, decimals: u32) -> Option<i128> {
    if decimals == DECIMALS {
        Some(price)
    } else if decimals < DECIMALS {
        price.checked_mul(10i128.checked_pow(DECIMALS - decimals)?)
    } else {
        Some(price / 10i128.checked_pow(decimals - DECIMALS)?)
    }
}
