// Resolver: every minute, call `resolve` on markets in their resolve window and `void`
// on markets whose window passed without an outcome. It has no special rights in the
// contract; it only saves users a click. Any funded testnet account can run it.
//
//   RESOLVER_SECRET=S... node resolver.mjs        # loop every 60 s
//   node resolver.mjs --once                      # one pass (uses a fresh Friendbot account if no secret)
import { contract, Keypair, rpc } from '@stellar/stellar-sdk';
const { basicNodeSigner } = contract;
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dep = JSON.parse(readFileSync(process.env.DEPLOYMENT ?? join(here, '..', 'deployments', 'testnet.json'), 'utf8'));
const INTERVAL = Number(process.env.INTERVAL_SECONDS ?? 60) * 1000;
const once = process.argv.includes('--once');

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function account() {
  if (process.env.RESOLVER_SECRET) return Keypair.fromSecret(process.env.RESOLVER_SECRET);
  const kp = Keypair.random();
  log('no RESOLVER_SECRET set; funding a throwaway account with Friendbot:', kp.publicKey());
  const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot failed: ${r.status}`);
  return kp;
}

const ERR = { 7: 'NotOpen', 8: 'TooEarly', 9: 'WindowClosed', 10: 'WindowOpen', 14: 'GuardUnavailable' };
const errName = (msg) => {
  const m = /Error\(Contract, #(\d+)\)/.exec(String(msg));
  return m ? ERR[m[1]] ?? `#${m[1]}` : String(msg).slice(0, 200);
};

async function main() {
  const kp = await account();
  const { signTransaction } = basicNodeSigner(kp, dep.networkPassphrase);
  const market = await contract.Client.from({
    contractId: dep.market,
    rpcUrl: dep.rpcUrl,
    networkPassphrase: dep.networkPassphrase,
    publicKey: kp.publicKey(),
    signTransaction,
  });
  log(`resolver ${kp.publicKey()} watching market ${dep.market}`);

  const unwrap = (r) => (r && typeof r.unwrap === 'function' ? r.unwrap() : r);

  async function send(method, id) {
    const tx = await market[method]({ id });
    if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) throw new Error(tx.simulation.error);
    const r = tx.result;
    if (r && typeof r.isOk === 'function' && !r.isOk()) throw new Error(`Error(Contract, #${r.unwrapErr()?.code ?? '?'}) ${r.unwrapErr()?.message ?? ''}`);
    const sent = await tx.signAndSend();
    return sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
  }

  async function pass() {
    const cfg = unwrap((await market.config()).result);
    const window = Number(cfg.resolve_window);
    const count = Number(unwrap((await market.market_count()).result));
    const now = Math.floor(Date.now() / 1000);
    let due = 0;
    for (let start = 0; start < count; start += 50) {
      const page = unwrap((await market.markets({ start: BigInt(start), limit: 50 })).result);
      for (const m of page) {
        if (m.status.tag !== 'Open') continue;
        const rt = Number(m.resolve_time);
        if (now < rt) continue;
        due++;
        const method = now < rt + window ? 'resolve' : 'void';
        try {
          const hash = await send(method, m.id);
          log(`${method} market #${m.id}: ok tx ${hash}`);
        } catch (e) {
          log(`${method} market #${m.id}: ${errName(e.message)} (will retry)`);
        }
      }
    }
    if (!due) log(`no markets due (${count} total)`);
  }

  await pass();
  if (once) return;
  setInterval(() => pass().catch((e) => log('pass failed:', e.message)), INTERVAL);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
