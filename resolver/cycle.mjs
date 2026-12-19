// Full cycle on testnet: create a short BTC market, fund two fresh accounts with the
// demo token, stake YES from one and NO from the other, wait for resolve_time, resolve
// from the guard, and claim. Prints every transaction hash and writes them to
// deployments/testnet-cycle.json.
//
//   node cycle.mjs               # ~7-20 minutes, depending on oracle update timing
import { contract, Keypair, rpc } from '@stellar/stellar-sdk';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const { basicNodeSigner } = contract;
const here = dirname(fileURLToPath(import.meta.url));
const depPath = process.env.DEPLOYMENT ?? join(here, '..', 'deployments', 'testnet.json');
const dep = JSON.parse(readFileSync(depPath, 'utf8'));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = new rpc.Server(dep.rpcUrl);
const steps = [];

async function fund(label) {
  const kp = Keypair.random();
  const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
  log(`${label}: ${kp.publicKey()}`);
  return kp;
}

async function clients(kp) {
  const { signTransaction } = basicNodeSigner(kp, dep.networkPassphrase);
  const opts = { rpcUrl: dep.rpcUrl, networkPassphrase: dep.networkPassphrase, publicKey: kp.publicKey(), signTransaction };
  return {
    market: await contract.Client.from({ ...opts, contractId: dep.market }),
    token: await contract.Client.from({ ...opts, contractId: dep.token }),
    guard: await contract.Client.from({ ...opts, contractId: dep.guard }),
  };
}

const unwrap = (r) => (r && typeof r.unwrap === 'function' ? r.unwrap() : r);

async function send(label, client, method, args) {
  const tx = await client[method](args);
  if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) throw new Error(tx.simulation.error);
  const r = tx.result;
  if (r && typeof r.isOk === 'function' && !r.isOk()) throw new Error(`contract error ${JSON.stringify(r.unwrapErr())}`);
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
  const result = unwrap(sent.result);
  steps.push({ step: label, hash, result: typeof result === 'bigint' ? result.toString() : result?.tag ?? result ?? null });
  log(`${label}: tx ${hash}`);
  return result;
}

async function main() {
  const [creator, yes, no] = [await fund('creator / resolver'), await fund('yes staker'), await fund('no staker')];
  const c = await clients(creator), y = await clients(yes), n = await clients(no);

  const cfg = unwrap((await c.market.config()).result);
  const price = unwrap((await c.guard.price({ asset: 'BTC' })).result);
  log(`guard BTC price: ${Number(price.price) / 1e14} from ${price.sources} sources`);

  const latest = await server.getLatestLedger();
  const ledger = await server.getLedgers({ startLedger: latest.sequence, pagination: { limit: 1 } }).catch(() => null);
  const now = Number(ledger?.ledgers?.[0]?.ledgerCloseTime ?? Math.floor(Date.now() / 1000));
  const lock = now + 60;
  const resolveAt = lock + Number(cfg.min_lock_gap);
  const id = await send('create', c.market, 'create', {
    creator: creator.publicKey(), asset: 'BTC', threshold: price.price,
    direction: { tag: 'Above', values: undefined }, lock_time: BigInt(lock), resolve_time: BigInt(resolveAt),
  });
  log(`market #${id}: "BTC above ${Number(price.price) / 1e14}?" locks ${new Date(lock * 1000).toISOString()}, resolves ${new Date(resolveAt * 1000).toISOString()}`);

  await send('faucet yes', y.token, 'faucet', { to: yes.publicKey() });
  await send('faucet no', n.token, 'faucet', { to: no.publicKey() });
  await send('deposit yes 100', y.market, 'deposit', { user: yes.publicKey(), id, side: { tag: 'Yes', values: undefined }, amount: 100_0000000n });
  await send('deposit no 150', n.market, 'deposit', { user: no.publicKey(), id, side: { tag: 'No', values: undefined }, amount: 150_0000000n });

  const wait = resolveAt - Math.floor(Date.now() / 1000) + 10;
  if (wait > 0) { log(`waiting ${wait}s for resolve_time`); await sleep(wait * 1000); }

  let status;
  for (let i = 0; i < 55; i++) {
    try { status = await send('resolve', c.market, 'resolve', { id }); break; }
    catch (e) {
      const code = /#(\d+)/.exec(e.message)?.[1];
      log(`resolve not yet possible (${code === '14' ? 'guard waiting for fresh prices' : e.message.slice(0, 120)}); retrying in 60s`);
      await sleep(60_000);
    }
  }
  if (!status) throw new Error('market did not resolve within the window');
  const m = unwrap((await c.market.get_market({ id })).result);
  log(`settled ${status.tag} at ${Number(m.settle_price) / 1e14} from ${m.settle_sources} sources`);

  const winner = status.tag === 'ResolvedYes' ? ['yes', y, yes] : status.tag === 'ResolvedNo' ? ['no', n, no] : null;
  if (winner) {
    const paid = await send(`claim (${winner[0]} wins)`, winner[1].market, 'claim', { user: winner[2].publicKey(), id });
    log(`winner paid ${Number(paid) / 1e7} dUSD`);
  } else {
    await send('claim refund yes', y.market, 'claim', { user: yes.publicKey(), id });
    await send('claim refund no', n.market, 'claim', { user: no.publicKey(), id });
  }

  const out = { market: dep.market, marketId: id.toString(), status: status.tag, settlePrice: m.settle_price.toString(), settleSources: m.settle_sources, steps, ranAt: new Date().toISOString() };
  writeFileSync(join(dirname(depPath), 'testnet-cycle.json'), JSON.stringify(out, null, 2) + '\n');
  log('wrote deployments/testnet-cycle.json');
}

main().catch((e) => { console.error(e); process.exit(1); });
