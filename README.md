# Stellar Hedge

**Hedging markets for the new dollars, settled by three oracles and no human.**

Stellar Hedge is a Soroban prediction market for hedging price moves: a stablecoin
depeg, a tokenized fund falling, or plain "BTC above $50,000" markets. Each market is
a yes/no question about a price at a fixed time. It settles from a **price guard**
that takes the median of **Reflector, RedStone and Chainlink**, and refuses stale or
diverging prices. If the guard cannot answer, the market refunds everyone. Nobody,
including the deployer, can decide an outcome.

> Example: "Will USDe be below $0.99 at 12:00 UTC on 31 January?" A USDe holder stakes
> YES as cover against a depeg; a trader who thinks the peg holds takes NO.

Built for Stellar Hacks: Full Orbit (December 2026). **Testnet only.**

- **Contracts on testnet:** [price guard](https://stellar.expert/explorer/testnet/contract/CCOFS7K5YUGYG56RDST4X2URXXESUKR7ZROB2BPEQXN527OZRF5UC7GT), [market](https://stellar.expert/explorer/testnet/contract/CCG5G7IMURJ4R6GR66PVNXTWEGRJV5DJAFM3AY2PVOLWSBUCTC6LYNSP), [demo token](https://stellar.expert/explorer/testnet/contract/CAA6JX6BKNNTA623G343HVCNFFAVBRXECLVW4ZOFW2NWVA4RP5NEDOZO)
- **One full cycle on testnet, with transaction hashes:** see [Deployment](#deployment)
- **Live app:** https://rajatwasan.github.io/predict-stellar/ (testnet; connect a wallet set to testnet)

![Market page after the testnet cycle: settled NO, three oracle readings, every transaction linked](docs/market.png)

## Who it is for

- **Holders** of USDe, USDT0, PYUSD or tokenized funds who want cover against a price
  drop, without trusting a counterparty or a resolver.
- **Traders** willing to take the other side and earn the hedgers' stakes when the
  price holds.

## How it works

```
             ┌──────────────┐  lastprice()        ┌───────────┐
             │              │────────────────────▶│ Reflector │
 create ───▶ │              │  read_price_data()  ├───────────┤
 deposit ──▶ │    market    │  verdict()  ┌──────▶│ RedStone  │
 resolve ──▶ │  (stakes and │────────────▶│ price ├───────────┤
 void ─────▶ │   payouts)   │             │ guard │ Chainlink │
 claim ────▶ │              │             └──────▶│           │
             └──────────────┘    latest_round()   └───────────┘
```

Two contracts in one Rust workspace:

### `price_guard`: "what is the price, and can it be trusted?"

| Rule | Default | Why |
|---|---|---|
| Fresh sources needed | 2 of 3 | Fewer returns `NotEnoughSources` |
| Maximum age | Set per source | Reflector 15 minutes (it updates every 5), Chainlink 2 hours, RedStone 6 hours; they update at very different rates, so one global limit does not work |
| Maximum spread | 50 basis points | Wider returns `SpreadTooWide`, **unless every source is on the same side of the market's threshold** |
| Median | Middle of 3, mean of 2 | At 14 decimals |
| Failing oracle | Skipped | A trap or error in one oracle never fails the guard |
| Asset config | Add-only | The admin can add an asset but never change one, so it cannot steer a live market |

The same-side exception matters for hedging. During a real depeg, sources diverge
most exactly when the event happens. A plain spread check would void the market,
and the hedger would get nothing in the one case they bought cover for. If Reflector
says $0.90, RedStone $0.95 and Chainlink $0.97, the question "below $0.99?" has the
same answer whichever source is right, so the guard answers YES. It refuses only when
sources straddle the threshold.

Each adapter was written against the live testnet contract, not the docs:

| Oracle | Interface used | Decimals and time |
|---|---|---|
| Reflector | SEP-40 `lastprice(Asset::Other(sym))` → `Option<{price: i128, timestamp}>` | 14 decimals, seconds |
| RedStone | Per-asset feed `read_price_data()` → `{price: U256, package_timestamp, write_timestamp}` | 8 decimals, milliseconds |
| Chainlink | Proxy `latest_round(data_id: BytesN<32>, decimals)` → `Result<{answer: I256, round_id, timestamp}>` | Asked for at 14 decimals, seconds |

### `market`: stakes and payouts

| Function | Who | When | Effect |
|---|---|---|---|
| `create(creator, asset, threshold, direction, lock_time, resolve_time)` | Anyone | Any time | Opens a market on an asset the guard knows |
| `deposit(user, id, side, amount)` | Anyone | Before `lock_time` | Moves stake tokens into the YES or NO pool |
| `resolve(id)` | Anyone | From `resolve_time`, for 1 hour | Asks the guard and records the outcome |
| `void(id)` | Anyone | After the window with no outcome | Makes every stake refundable |
| `claim(user, id)` | Each staker | After resolve or void | Pays winnings or refunds |

Rules:

- A winner receives `stake × total_pool / winning_pool`, rounded down. Rounding dust
  stays in the contract (less than one unit per winner, checked by the property test).
- **Price at resolve time:** every reading must be within its source's max age, and
  at least one must be taken at or after `resolve_time − 10 minutes`. RedStone and
  Chainlink publish on price deviation or a heartbeat, so an older timestamp means
  "has not moved past the oracle's deviation threshold". The recent reading anchors
  the answer to the resolve time, and the spread check makes the older readings
  agree with it. Requiring every source to update after resolve time was tried first;
  on testnet it left markets unresolvable, because RedStone and Chainlink often go
  20 to 60 minutes without an update.
- If either side has no stake, `resolve` voids the market.
- If the guard refuses for the whole 1-hour window, anyone can `void` it.
- Staking closes at least 5 minutes before resolve time (`min_lock_gap`), so nobody
  can stake once the outcome is nearly known.
- Prices are compared strictly: a price exactly at the threshold is NO.
- Every state change emits an event and extends storage lifetime. There is no admin
  and no upgrade function.

### Also in the repo

- `demo_usd`: a plain Soroban token (7 decimals) with an open `faucet`, so judges can
  fund a wallet in one click without trustlines. The market takes any token, so
  Circle's testnet USDC works too.
- `mock_oracles`: test doubles that copy the three oracle interfaces exactly.
- `web/`: Next.js app with four screens: Markets, Market, Create, My positions.
- `resolver/`: a script anyone can run that resolves due markets every minute. It has
  no special rights; it only saves users a click.

## How to run

### Prerequisites

- Rust (stable) with `rustup target add wasm32v1-none`
- [Stellar CLI](https://developers.stellar.org/docs/tools/cli) v25.2 or newer, to build the Wasm (deploying uses the JS SDK):
  `cargo install --locked stellar-cli` (on Linux, first `apt install libdbus-1-dev pkg-config libudev-dev`)
- Node.js 22 and `jq`
- A Stellar wallet set to **testnet** (Freighter, xBull, Albedo, Lobstr, Hana and
  others work through Stellar Wallets Kit)

### Run the web app against the deployed contracts

The hosted copy is at https://rajatwasan.github.io/predict-stellar/. To run it locally:

```bash
cd web && npm install && npm run dev
```

Open http://localhost:3000. The contract IDs are in `web/src/lib/deployment.json`.
No environment variables or secrets are needed.

### Run the tests

```bash
cargo test --workspace
```

### Deploy your own copy to testnet

```bash
scripts/deploy.sh
```

This creates and funds a `deployer` identity with Friendbot, builds and deploys the
three contracts, configures BTC, ETH and XLM in the guard, and writes the contract IDs
to `deployments/testnet.json` and `web/src/lib/deployment.json`.

### Run the resolver

```bash
cd resolver && npm install && npm start
```

Set `RESOLVER_SECRET=S...` to use your own funded account; without it the script
funds a throwaway account with Friendbot.

### Run one full cycle from the command line

```bash
cd resolver && npm install && node cycle.mjs
```

It creates a BTC market that resolves in about 6 minutes, funds two fresh accounts,
stakes YES and NO, resolves from the live oracles and claims. It writes every
transaction hash to `deployments/testnet-cycle.json`.

## Demo for judges (about 10 minutes)

1. Open the app, connect a testnet wallet, and press **Get 1,000 dUSD**. If the
   account is new, fund it first at https://lab.stellar.org/account/fund.
2. On **Create**, press **Create 10-minute demo market on BTC**. The threshold is the
   guard's current median, so the outcome is a coin flip.
3. Stake on YES from one wallet and on NO from another (a second browser profile works).
4. The market page shows the countdown, the pool split, each oracle's reading with its
   age, and the guard's verdict if it resolved now.
5. At resolve time the resolver settles it, or press **Resolve now**.
6. Claim from the winning wallet on the market page or **My positions**.
7. Every transaction is linked from the market page to stellar.expert.

## Deployment

Deployed to Stellar **testnet** on 18 December 2026 (`deployments/testnet.json`):

| Contract | ID |
|---|---|
| `price_guard` | [`CCOFS7K5YUGYG56RDST4X2URXXESUKR7ZROB2BPEQXN527OZRF5UC7GT`](https://stellar.expert/explorer/testnet/contract/CCOFS7K5YUGYG56RDST4X2URXXESUKR7ZROB2BPEQXN527OZRF5UC7GT) |
| `market` | [`CCG5G7IMURJ4R6GR66PVNXTWEGRJV5DJAFM3AY2PVOLWSBUCTC6LYNSP`](https://stellar.expert/explorer/testnet/contract/CCG5G7IMURJ4R6GR66PVNXTWEGRJV5DJAFM3AY2PVOLWSBUCTC6LYNSP) |
| `demo_usd` (stake token) | [`CAA6JX6BKNNTA623G343HVCNFFAVBRXECLVW4ZOFW2NWVA4RP5NEDOZO`](https://stellar.expert/explorer/testnet/contract/CAA6JX6BKNNTA623G343HVCNFFAVBRXECLVW4ZOFW2NWVA4RP5NEDOZO) |

Guard assets: **BTC** (Reflector, RedStone, Chainlink), **ETH** (Reflector,
RedStone), **XLM** (Reflector, Chainlink). At deploy, the guard read BTC at
$44,306.96 from all three sources.

### One full cycle on testnet

`resolver/cycle.mjs`, run on 18 December 2026 (`deployments/testnet-cycle.json`):
market #0, "Will BTC be above $44,306.96 at 10:27:15 UTC?", YES 100 dUSD against NO
150 dUSD.

| Step | Transaction |
|---|---|
| create | [`0a4e68d3e507…`](https://stellar.expert/explorer/testnet/tx/0a4e68d3e50723dabb0f80204b0ae2911bf846f05ce3df8961dfebc0b27f823c) |
| faucet (YES staker) | [`cd5497c1e615…`](https://stellar.expert/explorer/testnet/tx/cd5497c1e615f671f5fd29dd7676f40664cb6628690a49274b838e742ee7f297) |
| faucet (NO staker) | [`f7dd957bcdc1…`](https://stellar.expert/explorer/testnet/tx/f7dd957bcdc1551b6cea9c19d4e331b98cae8293878bdd688a6c314788b0de19) |
| deposit YES 100 | [`c891106b1edb…`](https://stellar.expert/explorer/testnet/tx/c891106b1edbe329ec1166669f76b776300c873965b6c0ecf85815fdf40233ae) |
| deposit NO 150 | [`bf001698cb5e…`](https://stellar.expert/explorer/testnet/tx/bf001698cb5ea60ef13b8d776fc7a6bad3ab5ec60ab33543d08eecfca23747b2) |
| resolve: NO, median $44,306.96 from 3 sources | [`d78b5c66a49e…`](https://stellar.expert/explorer/testnet/tx/d78b5c66a49e39a2671975c63d3e2c062a897d0e6f5f416fb2ad3d16f211c314) |
| claim: NO staker paid 250 dUSD | [`54babad84ebd…`](https://stellar.expert/explorer/testnet/tx/54babad84ebd3443c7e99bcfff4b2424f63b75c23a5c887017c0a66a4e0211aa) |

It resolved 16 seconds after resolve time. The median equalled the threshold exactly
(RedStone had not moved since the market was created), so the strict comparison
made it NO.

### Web app

Live at **https://rajatwasan.github.io/predict-stellar/**. `web/` builds to a static
site, and `.github/workflows/pages.yml` publishes it to GitHub Pages on every push to
`main` that changes `web/` or `deployments/`.

## What is unfinished or mocked

- **Testnet only.** No mainnet deployment; prediction markets are regulated in many
  places.
- **The stake token is a demo token** (`dUSD`, no value) so judges do not need a
  USDC faucet. The market accepts any token address.
- **No live stablecoin depeg market.** Testnet oracles serve BTC, ETH, XLM and a few
  others; no testnet feed for USDe, USDT0 or PYUSD was found. Depeg behaviour,
  including wide-spread same-side resolution, is covered by unit tests with mock
  oracles (`verdict_answers_wide_spread_when_unanimous`,
  `depeg_with_wide_spread_still_resolves`).
- **Asset coverage on testnet:** BTC has all three sources; ETH has Reflector and
  RedStone; XLM has Reflector and Chainlink.
- **Pooled stakes are not fixed-price cover.** Payout depends on what others stake
  until the market locks, so a hedger does not know the exact payout in advance. An
  order book or market maker was out of scope.
- **The resolver** is a script you run, not a hosted service.
- **Not done:** passkey sign-up, sponsored fees, fees, governance, "touched the level
  at any time" markets, upgrades.
- **No audit.** Do not use with real funds.

## Repository layout

```
contracts/price_guard   guard contract, adapters, unit tests
contracts/market        market contract, unit tests, property test
contracts/demo_usd      demo stake token with faucet
contracts/mock_oracles  test doubles for Reflector, RedStone, Chainlink
web/                    Next.js app (static export)
resolver/               resolver loop and full-cycle script
scripts/deploy.sh       build, deploy and configure on testnet
deployments/            contract IDs and cycle transaction hashes
```

## License

MIT
