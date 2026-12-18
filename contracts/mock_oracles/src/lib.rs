//! Test doubles for the three oracle interfaces the price guard reads. Each copies the
//! function names, argument types and return types of the live testnet contract, and
//! adds setters plus a `fail` switch that makes every read return an error.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, BytesN, Env, Symbol, I256, U256,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MockError {
    NoData = 1,
    Failing = 2,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Price(Symbol),
    Decimals,
    Fail,
    Feed,
    Round(BytesN<32>),
}

// ---------------------------------------------------------------- Reflector (SEP-40)

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(soroban_sdk::Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contract]
pub struct MockReflector;

#[contractimpl]
impl MockReflector {
    pub fn __constructor(env: Env, decimals: u32) {
        env.storage().instance().set(&Key::Decimals, &decimals);
    }
    pub fn set_price(env: Env, symbol: Symbol, price: i128, timestamp: u64) {
        env.storage().instance().set(
            &Key::Price(symbol),
            &PriceData { price, timestamp },
        );
    }
    pub fn clear(env: Env, symbol: Symbol) {
        env.storage().instance().remove(&Key::Price(symbol));
    }
    pub fn set_fail(env: Env, fail: bool) {
        env.storage().instance().set(&Key::Fail, &fail);
    }
    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&Key::Decimals).unwrap()
    }
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        if env.storage().instance().get(&Key::Fail).unwrap_or(false) {
            panic!("reflector mock failing");
        }
        match asset {
            Asset::Other(s) => env.storage().instance().get(&Key::Price(s)),
            Asset::Stellar(_) => None,
        }
    }
}

// ---------------------------------------------------------------- RedStone feed

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedStonePriceData {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

#[contract]
pub struct MockRedStone;

#[contractimpl]
impl MockRedStone {
    pub fn __constructor(env: Env, decimals: u64) {
        env.storage().instance().set(&Key::Decimals, &decimals);
    }
    /// `timestamp_ms` in milliseconds, as the real feed reports it.
    pub fn set_price(env: Env, price: u128, timestamp_ms: u64) {
        let data = RedStonePriceData {
            package_timestamp: timestamp_ms,
            price: U256::from_u128(&env, price),
            write_timestamp: timestamp_ms,
        };
        env.storage().instance().set(&Key::Feed, &data);
    }
    pub fn set_fail(env: Env, fail: bool) {
        env.storage().instance().set(&Key::Fail, &fail);
    }
    pub fn decimals(env: Env) -> u64 {
        env.storage().instance().get(&Key::Decimals).unwrap()
    }
    pub fn read_price_data(env: Env) -> Result<RedStonePriceData, MockError> {
        if env.storage().instance().get(&Key::Fail).unwrap_or(false) {
            return Err(MockError::Failing);
        }
        env.storage()
            .instance()
            .get(&Key::Feed)
            .ok_or(MockError::NoData)
    }
}

// ---------------------------------------------------------------- Chainlink proxy

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub answer: I256,
    pub round_id: u64,
    pub timestamp: u64,
}

#[contract]
pub struct MockChainlink;

#[contractimpl]
impl MockChainlink {
    /// `answer` at 18 decimals, as the real cache stores it.
    pub fn set_round(env: Env, data_id: BytesN<32>, answer: i128, timestamp: u64) {
        let round = Round {
            answer: I256::from_i128(&env, answer),
            round_id: 1,
            timestamp,
        };
        env.storage().instance().set(&Key::Round(data_id), &round);
    }
    pub fn set_fail(env: Env, fail: bool) {
        env.storage().instance().set(&Key::Fail, &fail);
    }
    pub fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Result<Round, MockError> {
        if env.storage().instance().get(&Key::Fail).unwrap_or(false) {
            return Err(MockError::Failing);
        }
        let mut round: Round = env
            .storage()
            .instance()
            .get(&Key::Round(data_id))
            .ok_or(MockError::NoData)?;
        // Rescale from 18 decimals, as the real proxy does.
        let divisor = I256::from_i128(&env, 10i128.pow(18 - decimals));
        round.answer = round.answer.div(&divisor);
        Ok(round)
    }
}
