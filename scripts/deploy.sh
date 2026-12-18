#!/usr/bin/env bash
# Build the contracts and deploy them to Stellar testnet: price guard (with BTC, ETH and
# XLM configured), demo token and market. Writes the contract IDs to
# deployments/testnet.json and web/src/lib/deployment.json.
#
#   scripts/deploy.sh                          # uses (or creates and funds) the "deployer" identity
#   SOURCE=alice scripts/deploy.sh
#   DEPLOYER_SECRET=S... scripts/deploy.sh     # skip the stellar keystore
#
# Needs: stellar CLI v25.2+ (to build), Rust with the wasm32v1-none target, Node.js 22.
# Market settings can be overridden with RESOLVE_WINDOW, PRICE_TOLERANCE, MIN_LOCK_GAP
# and MAX_HORIZON (seconds).
set -euo pipefail
cd "$(dirname "$0")/.."

SOURCE=${SOURCE:-deployer}
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

say "Building contracts"
for pkg in price_guard market demo_usd; do
  stellar contract build --package "$pkg" >/dev/null 2>&1
  ls -l "target/wasm32v1-none/release/$pkg.wasm" | awk '{print "  " $NF ": " $5 " bytes"}'
done

if [ -z "${DEPLOYER_SECRET:-}" ]; then
  if ! stellar keys address "$SOURCE" >/dev/null 2>&1; then
    say "Creating identity '$SOURCE' with Friendbot"
    stellar keys generate "$SOURCE" --network testnet  # funded by deploy.mjs
  fi
  DEPLOYER_SECRET=$(stellar keys show "$SOURCE")
fi

say "Deploying to testnet"
(cd resolver && [ -d node_modules ] || npm ci --silent)
# Node's fetch honours HTTPS_PROXY only with this flag; harmless elsewhere.
DEPLOYER_SECRET=$DEPLOYER_SECRET NODE_USE_ENV_PROXY=1 NODE_NO_WARNINGS=1 node resolver/deploy.mjs
