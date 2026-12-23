'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FinishStrip } from '@/components/FinishStrip';
import { Clock } from '@/components/Icons';
import { useOracle } from '@/components/useOracle';
import { useToast } from '@/components/Toast';
import { useWallet } from '@/components/Wallet';
import { fmtPrice, fmtTime, guardClient, marketClient, parseFixed, PRICE_DECIMALS, read, write, type MarketConfig } from '@/lib/stellar';

const toLocalInput = (unix: number) => {
  const d = new Date(unix * 1000);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (s: string) => Math.floor(new Date(s).getTime() / 1000);

export default function CreatePage() {
  const { address, signer, connect } = useWallet();
  const toast = useToast();
  const router = useRouter();
  const [assets, setAssets] = useState<string[]>([]);
  const [cfg, setCfg] = useState<MarketConfig | null>(null);
  const [asset, setAsset] = useState('BTC');
  const [threshold, setThreshold] = useState('');
  const [direction, setDirection] = useState<'Above' | 'Below'>('Above');
  // Default times are set after mount: the page is prerendered, so "now" must be the visitor's.
  const [lock, setLock] = useState('');
  const [resolve, setResolve] = useState('');
  useEffect(() => {
    const s = Math.floor(Date.now() / 1000);
    setLock(toLocalInput(s + 23 * 3600));
    setResolve(toLocalInput(s + 24 * 3600));
  }, []);
  const [busy, setBusy] = useState('');
  const { readings, median, config: assetCfg } = useOracle(asset);
  const price = median;

  useEffect(() => {
    read<string[]>(guardClient(), 'assets').then((a) => { setAssets(a); if (a.length && !a.includes(asset)) setAsset(a[0]); }).catch((e) => toast.err(e.message));
    read<MarketConfig>(marketClient(), 'config').then(setCfg).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const t = useMemo(() => { try { return parseFixed(threshold, PRICE_DECIMALS); } catch { return null; } }, [threshold]);
  const lockAt = fromLocalInput(lock);
  const resolveAt = fromLocalInput(resolve);
  const gap = Number(cfg?.min_lock_gap ?? 300n);
  const timeErr = !lock || !resolve || Number.isNaN(lockAt) || Number.isNaN(resolveAt)
    ? 'Pick both times'
    : lockAt <= Math.floor(Date.now() / 1000) ? 'Staking must close in the future'
    : resolveAt - lockAt < gap ? `Resolve at least ${gap / 60} minutes after staking closes`
    : '';
  const thresholdErr = threshold && t === null ? 'Enter a price such as 0.99 or 50000' : t === 0n ? 'Must be above zero' : '';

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
    if (!t) return toast.err('Threshold: enter a positive number');
    create({ threshold: t, direction, lock: lockAt, resolve: resolveAt }, 'custom');
  }

  function demo() {
    if (typeof price !== 'object' || !price) return toast.err('The guard has no price for this asset right now');
    const s = Math.floor(Date.now() / 1000);
    create({ threshold: price.price, direction: 'Above', lock: s + 300, resolve: s + 600 }, 'demo');
  }

  const priceText = price === null ? 'Reading oracles…' : typeof price === 'string' ? `Guard would refuse: ${price}` : `${fmtPrice(price.price)} from ${price.sources} sources`;
  const needWallet = !address;

  return (
    <div className="create">
      <header className="page-head">
        <h1>Open a market</h1>
        <p className="lede">Pick an asset and a line. The guard settles it from the oracles; nobody, including you, can change the outcome.</p>
      </header>

      <div className="asset-pick">
        <span className="field-label" id="asset-label">Asset</span>
        <div className="seg" role="radiogroup" aria-labelledby="asset-label">
          {(assets.length ? assets : [asset]).map((a) => (
            <button key={a} role="radio" aria-checked={a === asset} className={a === asset ? 'on' : ''} onClick={() => setAsset(a)}>{a}</button>
          ))}
        </div>
        <span className="asset-price num">{priceText}</span>
      </div>

      <div className="create-grid">
        <section className="panel demo" aria-labelledby="demo-title">
          <h2 id="demo-title"><Clock /> 10-minute demo</h2>
          <p className="demo-q">Will {asset} be above {typeof price === 'object' && price ? <b className="num">{fmtPrice(price.price)}</b> : 'its current guard price'} in 10 minutes?</p>
          <ol className="demo-steps">
            <li><b>Now</b> Staking opens: stake YES from one wallet, NO from another.</li>
            <li><b>+5 min</b> Staking closes.</li>
            <li><b>+10 min</b> Anyone can resolve; the guard settles it.</li>
          </ol>
          {needWallet ? (
            <button className="btn primary wide" onClick={() => connect().catch((e) => toast.err(String(e?.message ?? e)))}>Connect wallet to create</button>
          ) : (
            <button className="btn primary wide" disabled={!!busy || typeof price !== 'object' || !price} onClick={demo}>
              {busy === 'demo' ? 'Creating…' : `Create demo market on ${asset}`}
            </button>
          )}
        </section>

        <section className="panel custom" aria-labelledby="custom-title">
          <h2 id="custom-title">Custom market</h2>
          <form className="form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <div className="field">
              <span className="field-label" id="dir-label">YES wins if {asset} is</span>
              <div className="seg" role="radiogroup" aria-labelledby="dir-label">
                {(['Above', 'Below'] as const).map((d) => (
                  <button type="button" key={d} role="radio" aria-checked={direction === d} className={direction === d ? 'on' : ''} onClick={() => setDirection(d)}>{d.toLowerCase()}</button>
                ))}
              </div>
            </div>
            <label className="field">
              <span className="field-label">Line (USD)</span>
              <span className="input-wrap">
                <span className="unit pre">$</span>
                <input value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder={typeof price === 'object' && price ? fmtPrice(price.price).slice(1) : '0.99'} inputMode="decimal" aria-invalid={!!thresholdErr} aria-describedby="th-hint" />
              </span>
              <span id="th-hint" className={thresholdErr ? 'hint err' : 'hint'}>{thresholdErr || 'For a depeg hedge on a stablecoin, try 0.99 below.'}</span>
            </label>
            <div className="two">
              <label className="field">
                <span className="field-label">Staking closes</span>
                <input type="datetime-local" value={lock} onChange={(e) => setLock(e.target.value)} aria-invalid={!!timeErr} />
              </label>
              <label className="field">
                <span className="field-label">Resolves at</span>
                <input type="datetime-local" value={resolve} onChange={(e) => setResolve(e.target.value)} aria-invalid={!!timeErr} />
              </label>
            </div>
            {timeErr && <span className="hint err">{timeErr}</span>}

            <div className="preview" aria-live="polite">
              <span className="field-label">Preview</span>
              <p className="preview-q">
                Will {asset} be {direction.toLowerCase()} <b className="num">{t ? fmtPrice(t) : '$…'}</b> at {resolve && !Number.isNaN(resolveAt) ? fmtTime(resolveAt) : '…'}?
              </p>
              <FinishStrip
                readings={readings}
                median={typeof price === 'object' && price ? price.price : null}
                threshold={t ?? undefined}
                direction={direction}
                maxSpreadBps={assetCfg?.max_spread_bps}
                compact
              />
            </div>

            {cfg && (
              <p className="fine">
                At least one oracle reading must be taken within {Number(cfg.price_tolerance) / 60} minutes before resolve time or later.
                Resolution stays open for {Number(cfg.resolve_window) / 60} minutes; after that anyone can void the market and every stake is refunded.
              </p>
            )}
            {needWallet ? (
              <button type="button" className="btn primary" onClick={() => connect().catch((e) => toast.err(String(e?.message ?? e)))}>Connect wallet to create</button>
            ) : (
              <button type="submit" className="btn primary" disabled={!!busy || !t || !!thresholdErr || !!timeErr}>{busy === 'custom' ? 'Creating…' : 'Create market'}</button>
            )}
          </form>
        </section>
      </div>
    </div>
  );
}
