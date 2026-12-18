//! Demo stake token for testnet: a plain Soroban token (7 decimals) with an open
//! `faucet` so judges can fund a wallet in one click, without trustlines. It has no
//! value and exists only so the demo does not depend on a third-party faucet. The
//! market contract takes any token address, so Circle's testnet USDC works the same.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token::TokenInterface,
    Address, Env, MuxedAddress, String,
};

/// 1,000 tokens at 7 decimals.
pub const FAUCET_AMOUNT: i128 = 1_000 * 10_000_000;

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 120 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum TokenError {
    InsufficientBalance = 1,
    InsufficientAllowance = 2,
    NegativeAmount = 3,
    AllowanceExpired = 4,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Balance(Address),
    Allowance(Address, Address),
}

#[contracttype]
#[derive(Clone)]
struct Allowance {
    amount: i128,
    live_until_ledger: u32,
}

#[contractevent(data_format = "single-value")]
pub struct Transfer {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(data_format = "single-value")]
pub struct Mint {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(data_format = "single-value")]
pub struct Burn {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Approve {
    #[topic]
    pub from: Address,
    #[topic]
    pub spender: Address,
    pub amount: i128,
    pub live_until_ledger: u32,
}

#[contract]
pub struct DemoUsd;

#[contractimpl]
impl DemoUsd {
    /// Mint 1,000 demo dollars to `to`. Open to anyone; testnet only.
    pub fn faucet(env: Env, to: Address) -> i128 {
        to.require_auth();
        add(&env, &to, FAUCET_AMOUNT);
        Mint {
            to,
            amount: FAUCET_AMOUNT,
        }
        .publish(&env);
        FAUCET_AMOUNT
    }
}

#[contractimpl]
impl TokenInterface for DemoUsd {
    fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        read_allowance(&env, &from, &spender)
    }

    fn approve(env: Env, from: Address, spender: Address, amount: i128, live_until_ledger: u32) {
        from.require_auth();
        non_negative(&env, amount);
        if amount > 0 && live_until_ledger < env.ledger().sequence() {
            soroban_sdk::panic_with_error!(&env, TokenError::AllowanceExpired);
        }
        let key = Key::Allowance(from.clone(), spender.clone());
        env.storage().temporary().set(
            &key,
            &Allowance {
                amount,
                live_until_ledger,
            },
        );
        if amount > 0 {
            let live_for = live_until_ledger - env.ledger().sequence();
            env.storage()
                .temporary()
                .extend_ttl(&key, live_for, live_for);
        }
        Approve {
            from,
            spender,
            amount,
            live_until_ledger,
        }
        .publish(&env);
    }

    fn balance(env: Env, id: Address) -> i128 {
        read_balance(&env, &id)
    }

    fn transfer(env: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        non_negative(&env, amount);
        let to = to.address();
        sub(&env, &from, amount);
        add(&env, &to, amount);
        Transfer { from, to, amount }.publish(&env);
    }

    fn transfer_from(env: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        non_negative(&env, amount);
        spend_allowance(&env, &from, &spender, amount);
        sub(&env, &from, amount);
        add(&env, &to, amount);
        Transfer { from, to, amount }.publish(&env);
    }

    fn burn(env: Env, from: Address, amount: i128) {
        from.require_auth();
        non_negative(&env, amount);
        sub(&env, &from, amount);
        Burn { from, amount }.publish(&env);
    }

    fn burn_from(env: Env, spender: Address, from: Address, amount: i128) {
        spender.require_auth();
        non_negative(&env, amount);
        spend_allowance(&env, &from, &spender, amount);
        sub(&env, &from, amount);
        Burn { from, amount }.publish(&env);
    }

    fn decimals(_env: Env) -> u32 {
        7
    }

    fn name(env: Env) -> String {
        String::from_str(&env, "Demo USD (testnet, no value)")
    }

    fn symbol(env: Env) -> String {
        String::from_str(&env, "dUSD")
    }
}

fn non_negative(env: &Env, amount: i128) {
    if amount < 0 {
        soroban_sdk::panic_with_error!(env, TokenError::NegativeAmount);
    }
}

fn read_balance(env: &Env, id: &Address) -> i128 {
    let key = Key::Balance(id.clone());
    let b = env.storage().persistent().get(&key).unwrap_or(0);
    if b > 0 {
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
    b
}

fn write_balance(env: &Env, id: &Address, amount: i128) {
    let key = Key::Balance(id.clone());
    env.storage().persistent().set(&key, &amount);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn add(env: &Env, id: &Address, amount: i128) {
    let b = read_balance(env, id);
    write_balance(env, id, b.checked_add(amount).expect("overflow"));
}

fn sub(env: &Env, id: &Address, amount: i128) {
    let b = read_balance(env, id);
    if b < amount {
        soroban_sdk::panic_with_error!(env, TokenError::InsufficientBalance);
    }
    write_balance(env, id, b - amount);
}

fn read_allowance(env: &Env, from: &Address, spender: &Address) -> i128 {
    let key = Key::Allowance(from.clone(), spender.clone());
    match env.storage().temporary().get::<_, Allowance>(&key) {
        Some(a) if a.live_until_ledger >= env.ledger().sequence() => a.amount,
        _ => 0,
    }
}

fn spend_allowance(env: &Env, from: &Address, spender: &Address, amount: i128) {
    let key = Key::Allowance(from.clone(), spender.clone());
    let a: Option<Allowance> = env.storage().temporary().get(&key);
    match a {
        Some(a) if a.live_until_ledger >= env.ledger().sequence() && a.amount >= amount => {
            env.storage().temporary().set(
                &key,
                &Allowance {
                    amount: a.amount - amount,
                    live_until_ledger: a.live_until_ledger,
                },
            );
        }
        _ => soroban_sdk::panic_with_error!(env, TokenError::InsufficientAllowance),
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use soroban_sdk::{testutils::Address as _, token::TokenClient};

    #[test]
    fn faucet_transfer_allowance() {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register(DemoUsd, ());
        let demo = DemoUsdClient::new(&env, &id);
        let token = TokenClient::new(&env, &id);
        let (a, b, c) = (
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
        );
        demo.faucet(&a);
        assert_eq!(token.balance(&a), FAUCET_AMOUNT);
        token.transfer(&a, &b, &100);
        assert_eq!(token.balance(&b), 100);
        assert!(token.try_transfer(&b, &a, &101).is_err());
        token.approve(&a, &c, &50, &1000);
        token.transfer_from(&c, &a, &b, &50);
        assert_eq!(token.balance(&b), 150);
        assert!(token.try_transfer_from(&c, &a, &b, &1).is_err());
        token.burn(&b, &150);
        assert_eq!(token.balance(&b), 0);
        assert_eq!(token.decimals(), 7);
    }
}
