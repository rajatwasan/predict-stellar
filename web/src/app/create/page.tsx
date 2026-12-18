'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/components/Toast';
import { useWallet } from '@/components/Wallet';
import { fmtPrice, guardClient, marketClient, parseFixed, PRICE_DECIMALS, read, write, type MarketConfig } from '@/lib/stellar';

interface PriceData { price: bigint; timestamp: bigint; sources: number }

const toLocalInput = (unix: number) => {
  const d = new Date(unix * 1000);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (s: string) => Math.floor(new Date(s).getTime() / 1000);

export default function CreatePage() {
  const { address, signer } = useWallet();
  const toast = useToast();
  const router = useRouter();
  const [assets, setAssets] = useState<string[]>([]);
  const [cfg, setCfg] = useState<MarketConfig | null>(null);
  const [asset, setAsset] = useState('BTC');
  const [price, setPrice] = useState<PriceData | string | null>(null);
  const [threshold, setThreshold] = useState('');
  const [direction, setDirection] = useState<'Above' | 'Below'>('Above');
  const now = Math.floor(Date.now() / 1000);
  const [lock, setLock] = useState(toLocalInput(now + 23 * 3600));
  const [resolve, setResolve] = useState(toLocalInput(now + 24 * 3600));
  const [busy, setBusy] = useState('');

  useEffect(() => {
    read<string[]>(guardClient(), 'assets').then((a) => { setAssets(a); if (a.length && !a.includes(asset)) setAsset(a[0]); }).catch((e) => toast.err(e.message));
    read<MarketConfig>(marketClient(), 'config').then(setCfg).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setPrice(null);
    read<PriceData>(guardClient(), 'price', { asset }).then(setPrice).catch((e) => setPrice((e as Error).message));
  }, [asset]);

  async function create(args: { threshold: bigint; direction: 'Above' | 'Below'; lock: number; resolve: number }, label: string) {
    if (!address) return toast.err('Connect a wallet first');
    setBusy(label);
    try {
      const { hash, result } = await write(marketClient(address, signer), 'create', {
        creator: address,
        asset,
        threshold: args.threshold,
        direction: { tag: args.direction, values: undefined },
        lock_time: BigInt(args.lock),
        resolve_time: BigInt(args.resolve),
      });
      const r = result as { unwrap?: () => bigint } | bigint;
      const id = typeof r === 'bigint' ? r : r?.unwrap?.();
      toast.ok(`Market #${id} created`, hash);
      router.push(`/market/?id=${id}`);
    } catch (e) {
      toast.err((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  function submit() {
    let t: bigint;
    try { t = parseFixed(threshold, PRICE_DECIMALS); } catch (e) { return toast.err('Threshold: ' + (e as Error).message); }
    create({ threshold: t, direction, lock: fromLocalInput(lock), resolve: fromLocalInput(resolve) }, 'custom');
  }

  function demo() {
    if (typeof price !== 'object' || !price) return toast.err('The guard has no price for this asset right now');
    const t = Math.floor(Date.now() / 1000);
    create({ threshold: price.price, direction: 'Above', lock: t + 300, resolve: t + 600 }, 'demo');
  }

  return (
    <div className="create">
      <h1>Open a market</h1>
      <section className="card highlight">
        <h2>10-minute demo market</h2>
        <p>
          “Will {asset} be above its current guard price at resolve time?” Staking closes in 5 minutes and the market
          resolves in 10. Stake YES from one wallet and NO from another, then watch it settle.
        </p>
        <button disabled={!!busy || typeof price !== 'object' || !price} onClick={demo}>
          {busy === 'demo' ? 'Creating…' : `Create 10-minute demo market on ${asset}`}
        </button>
      </section>

      <section className="card">
        <h2>Custom market</h2>
        <div className="form">
          <label>Asset
            <select value={asset} onChange={(e) => setAsset(e.target.value)}>
              {(assets.length ? assets : [asset]).map((a) => <option key={a}>{a}</option>)}
            </select>
          </label>
          <p className="muted small">
            Guard price now: {price === null ? '…' : typeof price === 'string' ? `unavailable (${price})` : `${fmtPrice(price.price)} from ${price.sources} sources`}
          </p>
          <label>Question
            <select value={direction} onChange={(e) => setDirection(e.target.value as 'Above' | 'Below')}>
              <option value="Above">price will be above</option>
              <option value="Below">price will be below</option>
            </select>
          </label>
          <label>Threshold (USD)
            <input value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="e.g. 0.99 or 50000" inputMode="decimal" />
          </label>
          <label>Staking closes
            <input type="datetime-local" value={lock} onChange={(e) => setLock(e.target.value)} />
          </label>
          <label>Resolves at
            <input type="datetime-local" value={resolve} onChange={(e) => setResolve(e.target.value)} />
          </label>
          {cfg && (
            <p className="muted small">
              Staking must close at least {Number(cfg.min_lock_gap) / 60} minutes before resolve time. To resolve, at least one oracle
              reading must be taken within {Number(cfg.price_tolerance) / 60} minutes before resolve time or later. Resolution is open
              for {Number(cfg.resolve_window) / 60} minutes, then the market can be voided.
            </p>
          )}
          <button disabled={!!busy} onClick={submit}>{busy === 'custom' ? 'Creating…' : 'Create market'}</button>
        </div>
      </section>
    </div>
  );
}
