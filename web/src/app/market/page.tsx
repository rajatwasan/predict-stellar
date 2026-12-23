'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { FinishStrip } from '@/components/FinishStrip';
import { External } from '@/components/Icons';
import { pays, PoolBar, StatusTag } from '@/components/MarketCard';
import { useNow } from '@/components/useNow';
import { useToast } from '@/components/Toast';
import { useWallet } from '@/components/Wallet';
import {
  countdown, EXPLORER, fmtPrice, fmtTime, fmtToken, GUARD_ERRORS, guardClient, marketClient, marketTxs, parseFixed, phase,
  question, read, short, TOKEN_DECIMALS, write,
  type Market, type MarketConfig, type Phase, type Position, type SourceReading, type TxEvent,
} from '@/lib/stellar';

interface Verdict { yes: boolean; price: bigint; timestamp: bigint; sources: number; unanimous: boolean; wide_spread: boolean }
interface AssetConfig { min_sources: number; max_spread_bps: number }

function ago(ts: bigint, now: number) {
  return `${countdown(now + Math.max(0, now - Number(ts)), now)} ago`;
}

function Timeline({ m, now, window, p }: { m: Market; now: number; window: number; p: Phase }) {
  const res = Number(m.resolve_time);
  const settled = p === 'yes' || p === 'no' || p === 'void';
  const stops = [
    { key: 'lock', label: 'Staking closes', at: Number(m.lock_time) },
    { key: 'resolve', label: 'Resolves', at: res },
    { key: 'end', label: 'Window ends, then void', at: res + window },
  ];
  const next = settled ? -1 : stops.findIndex((s) => now < s.at);
  return (
    <ol className="timeline" aria-label="Timeline">
      {stops.map((s, i) => {
        const state = next === -1 || i < next ? 'done' : i === next ? 'next' : 'later';
        return (
          <li key={s.key} className={`stop ${state}`} aria-current={state === 'next' ? 'step' : undefined}>
            <span className="stop-label">{s.label}</span>
            <span className="stop-time num">{fmtTime(s.at)}</span>
            {state === 'next' && <span className="stop-count num">in {countdown(s.at, now)}</span>}
          </li>
        );
      })}
      <li className={`stop ${settled ? 'done final' : 'later'}`}>
        <span className="stop-label">Outcome</span>
        <span className="stop-time">{p === 'yes' ? 'YES won' : p === 'no' ? 'NO won' : p === 'void' ? 'Void, refunded' : 'Pending'}</span>
      </li>
    </ol>
  );
}

function MarketView() {
  const params = useSearchParams();
  const id = BigInt(params.get('id') ?? '0');
  const { address, signer, connect } = useWallet();
  const toast = useToast();
  const now = useNow();

  const [m, setM] = useState<Market | null>(null);
  const [cfg, setCfg] = useState<MarketConfig | null>(null);
  const [readings, setReadings] = useState<SourceReading[] | null>(null);
  const [assetCfg, setAssetCfg] = useState<AssetConfig | null>(null);
  const [verdict, setVerdict] = useState<Verdict | string | null>(null);
  const [pos, setPos] = useState<Position | null>(null);
  const [claimable, setClaimable] = useState<bigint>(0n);
  const [txs, setTxs] = useState<TxEvent[] | null>(null);
  const [amount, setAmount] = useState('10');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [market, config] = await Promise.all([
        read<Market>(marketClient(), 'get_market', { id }),
        read<MarketConfig>(marketClient(), 'config'),
      ]);
      setM(market);
      setCfg(config);
      setError('');
      read<SourceReading[]>(guardClient(), 'readings', { asset: market.asset }).then(setReadings).catch(() => setReadings([]));
      read<AssetConfig>(guardClient(), 'asset_config', { asset: market.asset }).then(setAssetCfg).catch(() => undefined);
      const notBefore = Number(market.resolve_time) - Number(config.price_tolerance);
      const nowS = Math.floor(Date.now() / 1000);
      read<Verdict>(guardClient(), 'verdict', {
        asset: market.asset,
        threshold: market.threshold,
        direction: market.direction,
        not_before: BigInt(nowS >= Number(market.resolve_time) ? notBefore : 0),
      }, GUARD_ERRORS).then(setVerdict).catch((e) => setVerdict((e as Error).message));
      marketTxs(id).then(setTxs).catch(() => setTxs([]));
      if (address) {
        read<Position>(marketClient(), 'get_position', { id, user: address }).then(setPos).catch(() => undefined);
        read<bigint>(marketClient(), 'claimable', { id, user: address }).then(setClaimable).catch(() => undefined);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id, address]);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  async function act(label: string, method: string, args: object, done: string) {
    if (!address) return toast.err('Connect a wallet first');
    setBusy(label);
    try {
      const { hash } = await write(marketClient(address, signer), method, args);
      toast.ok(done, hash);
      await load();
    } catch (e) {
      toast.err((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  if (error) return <p className="notice err">{error}</p>;
  if (!m || !cfg) return <PageLoading />;

  const window = Number(cfg.resolve_window);
  const p = phase(m, now, window);
  const settled = p === 'yes' || p === 'no' || p === 'void';
  const decided = p === 'yes' || p === 'no';
  const total = m.yes_pool + m.no_pool;
  const median = typeof verdict === 'object' && verdict ? verdict.price : null;
  const stakeErr = (() => { try { return parseFixed(amount, TOKEN_DECIMALS) > 0n ? '' : 'Enter an amount above zero'; } catch (e) { return (e as Error).message; } })();

  return (
    <div className="market">
      <nav className="crumbs" aria-label="Breadcrumb"><Link href="/">Markets</Link><span aria-hidden="true">/</span><span>#{m.id.toString()}</span></nav>
      <header className="market-head">
        <StatusTag p={p} />
        <h1>{question(m)}</h1>
        <p className="meta">Market #{m.id.toString()} · created by <a href={`${EXPLORER}/account/${m.creator}`} target="_blank" rel="noreferrer">{short(m.creator)}</a> · paid in demo dUSD</p>
      </header>

      <div className="market-grid">
        <section className="panel finish" aria-labelledby="finish-title">
          <div className="panel-head">
            <h2 id="finish-title">{decided ? 'Photo finish' : 'Where the oracles are now'}</h2>
            <span className="panel-note">{m.asset} · YES if {m.direction.tag === 'Above' ? 'above' : 'below'} the line</span>
          </div>
          <FinishStrip
            readings={readings}
            median={median}
            threshold={m.threshold}
            direction={m.direction.tag}
            settled={decided ? { price: m.settle_price, outcome: p === 'yes' ? 'yes' : 'no' } : null}
            maxSpreadBps={assetCfg?.max_spread_bps}
          />
          <div className="verdict">
            {decided ? (
              <p>
                Settled <b className={p === 'yes' ? 'yes-text' : 'no-text'}>{p === 'yes' ? 'YES' : 'NO'}</b> at <b className="num">{fmtPrice(m.settle_price)}</b> from {m.settle_sources} sources.{' '}
                <span className="fine">Oldest reading used: {fmtTime(m.settle_timestamp)}. The oracle ticks show today&apos;s prices.</span>
              </p>
            ) : p === 'void' ? (
              <p>Void: every stake is refundable.</p>
            ) : typeof verdict === 'string' ? (
              <p className="warn-text">The guard would refuse right now: {verdict}.</p>
            ) : verdict ? (
              <p>
                Median <b className="num">{fmtPrice(verdict.price)}</b> from {verdict.sources} sources →{' '}
                <b className={verdict.yes ? 'yes-text' : 'no-text'}>{verdict.yes ? 'YES' : 'NO'}</b>
                {p === 'open' || p === 'locked' ? ' if it resolved now' : ''}
                {verdict.wide_spread && ' (sources disagree, but all are on the same side)'}.
              </p>
            ) : (
              <p className="muted">Asking the guard…</p>
            )}
          </div>

          <table className="data oracles">
            <thead><tr><th scope="col">Source</th><th scope="col" className="r">Price</th><th scope="col" className="r">Age</th><th scope="col">State</th></tr></thead>
            <tbody>
              {!readings && [0, 1, 2].map((i) => <tr key={i}><td colSpan={4}><div className="skeleton line" /></td></tr>)}
              {readings?.map((r) => (
                <tr key={r.source.tag}>
                  <th scope="row">{r.source.tag}</th>
                  <td className="r num">{r.ok ? fmtPrice(r.price) : '—'}</td>
                  <td className="r num">{r.ok ? ago(r.timestamp, now) : '—'}</td>
                  <td><span className={`state ${r.fresh ? 'fresh' : r.ok ? 'stale' : 'down'}`}>{r.fresh ? 'Fresh' : r.ok ? 'Stale' : 'No data'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="fine">
            The guard drops stale sources, needs at least {assetCfg?.min_sources ?? 2} fresh ones (one of them taken near resolve time), and
            refuses if they are more than {assetCfg ? (assetCfg.max_spread_bps / 100).toFixed(2) : '0.50'}% apart, unless all of them are on the same side of the line.
          </p>
        </section>

        <aside className="panel stake" aria-labelledby="stake-title">
          <h2 id="stake-title">{p === 'open' ? 'Stake' : 'Pool'}</h2>
          <div className="tote">
            <div className={`tote-side yes${p === 'yes' ? ' won' : ''}`}>
              <span className="label">YES pays</span>
              <span className="big num">{pays(m, 'yes')}</span>
              <span className="num sub">{fmtToken(m.yes_pool)} dUSD</span>
            </div>
            <div className={`tote-side no${p === 'no' ? ' won' : ''}`}>
              <span className="label">NO pays</span>
              <span className="big num">{pays(m, 'no')}</span>
              <span className="num sub">{fmtToken(m.no_pool)} dUSD</span>
            </div>
          </div>
          <PoolBar yes={m.yes_pool} no={m.no_pool} label={false} />
          <p className="fine">Pool {fmtToken(total)} dUSD. Winners split the whole pool pro rata; the payout changes until staking closes.</p>

          {p === 'open' && (
            <form className="stake-form" onSubmit={(e) => e.preventDefault()}>
              <label className="field">
                <span className="field-label">Amount</span>
                <span className="input-wrap">
                  <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" aria-invalid={!!stakeErr} aria-describedby="stake-hint" />
                  <span className="unit">dUSD</span>
                </span>
                <span id="stake-hint" className={stakeErr ? 'hint err' : 'hint'}>{stakeErr || `Staking closes in ${countdown(Number(m.lock_time), now)}`}</span>
              </label>
              {address ? (
                <div className="stake-buttons">
                  {(['Yes', 'No'] as const).map((side) => (
                    <button
                      key={side}
                      type="button"
                      className={`btn ${side === 'Yes' ? 'yes' : 'no'}`}
                      disabled={!!busy || !!stakeErr}
                      onClick={() => act(side, 'deposit', { user: address, id, side: { tag: side, values: undefined }, amount: parseFixed(amount, TOKEN_DECIMALS) }, `Staked ${amount} on ${side.toUpperCase()}`)}
                    >
                      {busy === side ? 'Signing…' : `Stake on ${side.toUpperCase()}`}
                    </button>
                  ))}
                </div>
              ) : (
                <button type="button" className="btn primary wide" onClick={() => connect().catch((e) => toast.err(String(e?.message ?? e)))}>Connect wallet to stake</button>
              )}
            </form>
          )}

          {p === 'locked' && <p className="notice">Staking is closed. The guard can settle this market from {fmtTime(m.resolve_time)}.</p>}
          {p === 'resolving' && (
            <div className="notice act">
              <p>Resolve time has passed. Anyone can ask the guard to settle it.</p>
              <button className="btn primary" disabled={!!busy} onClick={() => act('resolve', 'resolve', { id }, 'Market resolved')}>
                {busy === 'resolve' ? 'Resolving…' : 'Resolve now'}
              </button>
            </div>
          )}
          {p === 'expired' && (
            <div className="notice act">
              <p>The guard gave no answer in the resolve window. Voiding refunds every stake.</p>
              <button className="btn primary" disabled={!!busy} onClick={() => act('void', 'void', { id }, 'Market voided: stakes are refundable')}>
                {busy === 'void' ? 'Voiding…' : 'Void and refund'}
              </button>
            </div>
          )}

          {address && pos && (pos.yes > 0n || pos.no > 0n) && (
            <div className="position">
              <h3>Your position</h3>
              <dl className="kv num">
                <div><dt>YES</dt><dd>{fmtToken(pos.yes)} dUSD</dd></div>
                <div><dt>NO</dt><dd>{fmtToken(pos.no)} dUSD</dd></div>
                {settled && <div><dt>Payout</dt><dd>{pos.claimed ? 'claimed' : `${fmtToken(claimable)} dUSD`}</dd></div>}
              </dl>
              {settled && !pos.claimed && claimable > 0n && (
                <button className="btn primary wide" disabled={!!busy} onClick={() => act('claim', 'claim', { user: address, id }, `Claimed ${fmtToken(claimable)} dUSD`)}>
                  {busy === 'claim' ? 'Claiming…' : `Claim ${fmtToken(claimable)} dUSD`}
                </button>
              )}
              {settled && !pos.claimed && claimable === 0n && <p className="fine">Nothing to claim on this outcome.</p>}
            </div>
          )}
        </aside>
      </div>

      <section className="panel" aria-labelledby="tl-title">
        <h2 id="tl-title">Timeline</h2>
        <Timeline m={m} now={now} window={window} p={p} />
        <p className="fine">To settle, every price must be within its source&apos;s max age and at least one taken after {fmtTime(Number(m.resolve_time) - Number(cfg.price_tolerance))}.</p>
      </section>

      <section className="panel" aria-labelledby="tx-title">
        <h2 id="tx-title">Transactions</h2>
        {txs === null && <div className="skeleton line w70" />}
        {txs && txs.length === 0 && <p className="fine">No transactions found in the last ~7 days of RPC history.</p>}
        {txs && txs.length > 0 && (
          <div className="table-scroll">
            <table className="data txs">
              <thead><tr><th scope="col">Event</th><th scope="col">Detail</th><th scope="col">Time</th><th scope="col" className="r">Transaction</th></tr></thead>
              <tbody>
                {txs.map((t) => (
                  <tr key={t.hash + t.kind}>
                    <th scope="row"><span className={`ev ${t.kind}`}>{t.kind}</span></th>
                    <td className="num">{t.detail}</td>
                    <td className="num muted">{new Date(t.when).toLocaleString()}</td>
                    <td className="r"><a className="hash num" href={`${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer">{short(t.hash)} <External /></a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function PageLoading() {
  return (
    <div className="page-loading" aria-busy="true" aria-label="Loading market">
      <div className="skeleton line w20" />
      <div className="skeleton line tall w70" />
      <div className="skeleton block" />
    </div>
  );
}

export default function MarketPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <MarketView />
    </Suspense>
  );
}
