// Upload and deploy the three contracts to testnet, configure the guard's assets, and
// write the contract IDs. Called by scripts/deploy.sh after `stellar contract build`.
//
//   DEPLOYER_SECRET=S... node deploy.mjs
import { contract, Keypair, Operation, rpc, TransactionBuilder, BASE_FEE, Address, StrKey, hash } from '@stellar/stellar-sdk';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

const { basicNodeSigner } = contract;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.RPC_URL ?? 'https://soroban-testnet.stellar.org';
const PASSPHRASE = 'Test SDF Network ; September 2015';
const WASM = join(root, 'target', 'wasm32v1-none', 'release');
const log = (...a) => console.log(...a);

// Oracle contracts on testnet (Stellar oracle providers page; interfaces checked
// against the live contracts, December 2026).
const REFLECTOR = 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63';
const REDSTONE_BTC = 'CA4ANRUJLWRNEY6JT46LP2O7YM2R7HJWYWWIQUPW3WQEYXTV7GHIPC3L';
const REDSTONE_ETH = 'CBCT7A5D5SBYUNXYD223N7ODZGENYJPEK32XNVWM3DJ4YFIWQGZUHWIM';
const CHAINLINK = 'CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4';
// Chainlink data IDs found in the cache contract's FeedUpdated events, checked with the
// proxy's description(): "BTC/USD" and "XLM/USD".
const CL_BTC = '01a0b4d920000332000000000000000000000000000000000000000000000000';
const CL_XLM = '017be2f55a000332000000000000000000000000000000000000000000000000';

const env = (k, d) => Number(process.env[k] ?? d);
const MARKET_CONFIG = {
  resolve_window: BigInt(env('RESOLVE_WINDOW', 3600)),   // seconds after resolve_time in which resolve works
  price_tolerance: BigInt(env('PRICE_TOLERANCE', 600)),  // readings older than resolve_time - this are ignored
  min_lock_gap: BigInt(env('MIN_LOCK_GAP', 300)),        // staking closes at least this long before resolve
  max_horizon: BigInt(env('MAX_HORIZON', 400 * 86400)),
};

const server = new rpc.Server(RPC);
const kp = Keypair.fromSecret(process.env.DEPLOYER_SECRET ?? (() => { throw new Error('set DEPLOYER_SECRET'); })());
const signer = basicNodeSigner(kp, PASSPHRASE);

async function submit(op, label) {
  const account = await server.getAccount(kp.publicKey());
  let tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(`${label}: send failed ${JSON.stringify(sent.errorResult)}`);
  const res = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (res.status !== 'SUCCESS') throw new Error(`${label}: ${res.status}`);
  log(`  ${label}: tx ${sent.hash}`);
  return res;
}

async function upload(name) {
  const wasm = readFileSync(join(WASM, `${name}.wasm`));
  await submit(Operation.uploadContractWasm({ wasm }), `upload ${name}`);
  return hash(wasm); // the wasm hash is its SHA-256
}

async function deploy(name, constructorArgs) {
  const wasmHash = await upload(name);
  const spec = contract.Spec.fromWasm(readFileSync(join(WASM, `${name}.wasm`)));
  const args = constructorArgs ? spec.funcArgsToScVals('__constructor', constructorArgs) : [];
  const res = await submit(
    Operation.createCustomContract({ address: new Address(kp.publicKey()), wasmHash, salt: randomBytes(32), constructorArgs: args }),
    `deploy ${name}`,
  );
  const rv = res.returnValue;
  const id = typeof rv?.toXDR === "function" ? Address.fromScVal(rv).toString() : String(rv);
  log(`  ${name}: ${id}`);
  return id;
}

async function ensureFunded() {
  try {
    await server.getAccount(kp.publicKey());
  } catch {
    log('  funding deployer with Friendbot');
    const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!r.ok) throw new Error(`friendbot failed: ${r.status} ${await r.text()}`);
  }
}

async function main() {
  log(`deployer ${kp.publicKey()}`);
  await ensureFunded();
  const guard = await deploy('price_guard', { admin: kp.publicKey() });
  const g = await contract.Client.from({ contractId: guard, rpcUrl: RPC, networkPassphrase: PASSPHRASE, publicKey: kp.publicKey(), ...signer });

  const src = (tag, values, max_age) => ({ source: { tag, values }, max_age: BigInt(max_age) });
  const assets = {
    BTC: { sources: [src('Reflector', [REFLECTOR, 'BTC'], 900), src('RedStone', [REDSTONE_BTC], 21600), src('Chainlink', [CHAINLINK, Buffer.from(CL_BTC, 'hex')], 7200)], min_sources: 2, max_spread_bps: 50 },
    ETH: { sources: [src('Reflector', [REFLECTOR, 'ETH'], 900), src('RedStone', [REDSTONE_ETH], 21600)], min_sources: 2, max_spread_bps: 50 },
    XLM: { sources: [src('Reflector', [REFLECTOR, 'XLM'], 900), src('Chainlink', [CHAINLINK, Buffer.from(CL_XLM, 'hex')], 7200)], min_sources: 2, max_spread_bps: 100 },
  };
  for (const [asset, config] of Object.entries(assets)) {
    const tx = await g.add_asset({ asset, config });
    const sent = await tx.signAndSend();
    log(`  add_asset ${asset}: tx ${sent.sendTransactionResponse?.hash}`);
  }

  const token = await deploy('demo_usd');
  const deployLedger = (await server.getLatestLedger()).sequence;
  const market = await deploy('market', { config: { guard, token, ...MARKET_CONFIG } });

  const out = {
    network: 'testnet', rpcUrl: RPC, networkPassphrase: PASSPHRASE,
    guard, market, token, guardAdmin: kp.publicKey(), deployedAt: new Date().toISOString(), deployLedger,
  };
  mkdirSync(join(root, 'deployments'), { recursive: true });
  writeFileSync(join(root, 'deployments', 'testnet.json'), JSON.stringify(out, null, 2) + '\n');
  copyFileSync(join(root, 'deployments', 'testnet.json'), join(root, 'web', 'src', 'lib', 'deployment.json'));
  log('\nlive guard prices:');
  for (const asset of Object.keys(assets)) {
    const r = (await g.price({ asset })).result;
    const v = r.isOk() ? r.unwrap() : null;
    log(`  ${asset}: ${v ? `$${(Number(v.price) / 1e14).toFixed(4)} from ${v.sources} sources` : `guard refuses (${JSON.stringify(r.unwrapErr())})`}`);
  }
  log('\nwrote deployments/testnet.json and web/src/lib/deployment.json');
  log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
