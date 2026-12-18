#!/usr/bin/env bash
# Build and deploy the price guard, demo token and market to Stellar testnet, configure
# the guard's assets, and write the contract IDs to deployments/testnet.json and the
# web app's config.
#
#   scripts/deploy.sh             # uses (or creates and funds) the "deployer" identity
#   SOURCE=alice scripts/deploy.sh
#
# Needs: stellar CLI v25.2+ (`cargo install --locked stellar-cli`), Rust with the
# wasm32v1-none target, jq.
set -euo pipefail
cd "$(dirname "$0")/.."

NETWORK=${NETWORK:-testnet}
SOURCE=${SOURCE:-deployer}
OUT=deployments/$NETWORK.json

# Oracle contracts on testnet (Stellar oracle providers page, checked December 2026).
REFLECTOR=CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63
REDSTONE_BTC=CA4ANRUJLWRNEY6JT46LP2O7YM2R7HJWYWWIQUPW3WQEYXTV7GHIPC3L
REDSTONE_ETH=CBCT7A5D5SBYUNXYD223N7ODZGENYJPEK32XNVWM3DJ4YFIWQGZUHWIM
CHAINLINK=CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4
# Chainlink data IDs, found from the cache contract's FeedUpdated events and checked
# with the proxy's description(): "BTC/USD" and "XLM/USD".
CL_BTC=01a0b4d920000332000000000000000000000000000000000000000000000000
CL_XLM=017be2f55a000332000000000000000000000000000000000000000000000000

# Market settings.
RESOLVE_WINDOW=${RESOLVE_WINDOW:-3600}   # seconds after resolve_time in which resolve works
PRICE_TOLERANCE=${PRICE_TOLERANCE:-600}  # readings older than resolve_time - this are ignored
MIN_LOCK_GAP=${MIN_LOCK_GAP:-300}        # staking closes at least this long before resolve
MAX_HORIZON=${MAX_HORIZON:-34560000}     # 400 days

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

if ! stellar keys address "$SOURCE" >/dev/null 2>&1; then
  say "Creating and funding identity '$SOURCE' on $NETWORK"
  stellar keys generate "$SOURCE" --network "$NETWORK" --fund
fi
ADMIN=$(stellar keys address "$SOURCE")
echo "deployer: $ADMIN"

say "Building contracts"
stellar contract build --package price_guard
stellar contract build --package market
stellar contract build --package demo_usd
WASM=target/wasm32v1-none/release

deploy() { # name wasm [constructor args...]
  local name=$1 wasm=$2; shift 2
  stellar contract deploy --wasm "$WASM/$wasm.wasm" --source "$SOURCE" --network "$NETWORK" --alias "$name" -- "$@" 2>/dev/null | tail -1
}
invoke() { # id fn args...
  local id=$1; shift
  stellar contract invoke --id "$id" --source "$SOURCE" --network "$NETWORK" -- "$@"
}

say "Deploying price_guard"
GUARD=$(deploy price_guard price_guard --admin "$ADMIN")
echo "price_guard: $GUARD"

say "Configuring guard assets (add-only)"
invoke "$GUARD" add_asset --asset BTC --config "{
  \"sources\": [
    {\"source\": {\"Reflector\": [\"$REFLECTOR\", \"BTC\"]}, \"max_age\": 900},
    {\"source\": {\"RedStone\": [\"$REDSTONE_BTC\"]}, \"max_age\": 3600},
    {\"source\": {\"Chainlink\": [\"$CHAINLINK\", \"$CL_BTC\"]}, \"max_age\": 7200}
  ],
  \"min_sources\": 2, \"max_spread_bps\": 50}"
invoke "$GUARD" add_asset --asset ETH --config "{
  \"sources\": [
    {\"source\": {\"Reflector\": [\"$REFLECTOR\", \"ETH\"]}, \"max_age\": 900},
    {\"source\": {\"RedStone\": [\"$REDSTONE_ETH\"]}, \"max_age\": 3600}
  ],
  \"min_sources\": 2, \"max_spread_bps\": 50}"
invoke "$GUARD" add_asset --asset XLM --config "{
  \"sources\": [
    {\"source\": {\"Reflector\": [\"$REFLECTOR\", \"XLM\"]}, \"max_age\": 900},
    {\"source\": {\"Chainlink\": [\"$CHAINLINK\", \"$CL_XLM\"]}, \"max_age\": 7200}
  ],
  \"min_sources\": 2, \"max_spread_bps\": 100}"

say "Deploying demo_usd"
TOKEN=$(deploy demo_usd demo_usd)
echo "demo_usd: $TOKEN"

say "Deploying market"
MARKET=$(deploy market market --config "{
  \"guard\": \"$GUARD\", \"token\": \"$TOKEN\",
  \"resolve_window\": $RESOLVE_WINDOW, \"price_tolerance\": $PRICE_TOLERANCE,
  \"min_lock_gap\": $MIN_LOCK_GAP, \"max_horizon\": $MAX_HORIZON}")
echo "market: $MARKET"

mkdir -p deployments
jq -n --arg guard "$GUARD" --arg market "$MARKET" --arg token "$TOKEN" --arg admin "$ADMIN" \
  --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{
    network: "testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    guard: $guard, market: $market, token: $token,
    guardAdmin: $admin, deployedAt: $at
  }' > "$OUT"
cp "$OUT" web/src/lib/deployment.json

say "Live guard prices"
for a in BTC ETH XLM; do
  echo -n "$a: "; invoke "$GUARD" price --asset "$a" 2>&1 | tail -1
done

say "Done. Contract IDs written to $OUT and web/src/lib/deployment.json"
cat "$OUT"
