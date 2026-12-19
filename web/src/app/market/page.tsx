'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { PoolBar } from '@/components/MarketCard';
import { useNow } from '@/components/useNow';
import { useToast } from '@/components/Toast';
import { useWallet } from '@/components/Wallet';
import {
  countdown, EXPLORER, fmtPrice, fmtTime, fmtToken, guardClient, marketClient, marketTxs, parseFixed, phase,
  PHASE_LABEL, question, read, short, TOKEN_DECIMALS, write,
  type Market, type MarketConfig, type Position, type SourceReading, type TxEvent,
} from '@/lib/stellar';

interface Verdict { yes: boolean; price: bigint; timestamp: bigint; sources: number; unanimous: boolean; wide_spread: boolean }

const SOURCE_NAME = { Reflector: 'Reflector', RedStone: 'RedStone', Chainlink: 'Chainlink' } as const;

function MarketView() {
  const params = useSearchParams();
  const id = BigInt(params.get('id') ?? '0');
  const { address, signer } = useWallet();
  const toast = useToast();
  const now = useNow();

  const [m, setM] = useState<Market | null>(null);
  const [cfg, setCfg] = useState<MarketConfig | null>(null);
  const [readings, setReadings] = useState<SourceReading[] | null>(null);
  const [verdict, setVerdict] = useState<Verdict | string | null>(null);
  const [pos, setPos] = useState<Position | null>(null);
  const [claimable, setClaimable] = useState<bigint>(0n);
  const [txs, setTxs] = useState<TxEvent[]>([]);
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
      const notBefore = Number(market.resolve_time) - Number(config.price_tolerance);
      const nowS = Math.floor(Date.now() / 1000);
      read<Verdict>(guardClient(), 'verdict', {
        asset: market.asset,
        threshold: market.threshold,
        direction: market.direction,
        not_before: BigInt(nowS >= Number(market.resolve_time) ? notBefore : 0),
      }).then(setVerdict).catch((e) => setVerdict((e as Error).message));
      marketTxs(id).then(setTxs).catch(() => undefined);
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

  if (error) return <p className="error">{error}</p>;
  if (!m || !cfg) return <p className="muted">Loading market…</p>;

  const window = Number(cfg.resolve_window);
  const p = phase(m, now, window);
  const total = m.yes_pool + m.no_pool;
  const odds = (side: bigint) => (side > 0n ? `${(Number((total * 100n) / side) / 100).toFixed(2)}x` : '—');
  const settled = p === 'yes' || p === 'no' || p === 'void';

  return (
    <div className="market">
      <div className="row">
        <span className={`badge ${p}`}>{PHASE_LABEL[p]}</span>
        <span className="muted">Market #{m.id.toString()} · created by {short(m.creator)}</span>
      </div>
      <h1>{question(m)}</h1>

      <div className="cols">
        <section className="card">
          <h2>Timeline</h2>
          <dl className="kv">
            <dt>Staking closes</dt><dd>{fmtTime(m.lock_time)}{p === 'open' && <b> · in {countdown(Number(m.lock_time), now)}</b>}</dd>
            <dt>Resolves at</dt><dd>{fmtTime(m.resolve_time)}{(p === 'open' || p === 'locked') && <b> · in {countdown(Number(m.resolve_time), now)}</b>}</dd>
            <dt>Resolve window</dt><dd>{window / 60} minutes, then void</dd>
            <dt>Prices used</dt><dd>each within its source&apos;s max age, at least one taken after {fmtTime(Number(m.resolve_time) - Number(cfg.price_tolerance))}</dd>
          </dl>

          <h2>Pool</h2>
          <PoolBar yes={m.yes_pool} no={m.no_pool} />
          <div className="row">
            <span className="yes-text">YES {fmtToken(m.yes_pool)} dUSD · pays {odds(m.yes_pool)}</span>
            <span className="no-text">NO {fmtToken(m.no_pool)} dUSD · pays {odds(m.no_pool)}</span>
          </div>
          <p className="muted small">Winners split the whole pool pro rata. Payout multiples change until staking closes.</p>

          {p === 'open' && (
            <div className="deposit">
              <label>
                Stake (dUSD)
                <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
              </label>
              {(['Yes', 'No'] as const).map((side) => (
                <button
                  key={side}
                  className={side === 'Yes' ? 'yes-btn' : 'no-btn'}
                  disabled={!!busy}
                  onClick={() => {
                    let amt: bigint;
                    try { amt = parseFixed(amount, TOKEN_DECIMALS); } catch (e) { return toast.err((e as Error).message); }
                    act(side, 'deposit', { user: address, id, side: { tag: side, values: undefined }, amount: amt }, `Staked ${amount} on ${side.toUpperCase()}`);
                  }}
                >
                  {busy === side ? 'Signing…' : `Stake on ${side.toUpperCase()}`}
                </button>
              ))}
            </div>
          )}

          {p === 'resolving' && (
            <button disabled={!!busy} onClick={() => act('resolve', 'resolve', { id }, 'Market resolved')}>
              {busy === 'resolve' ? 'Resolving…' : 'Resolve now'}
            </button>
          )}
          {p === 'expired' && (
            <button disabled={!!busy} onClick={() => act('void', 'void', { id }, 'Market voided: stakes are refundable')}>
              {busy === 'void' ? 'Voiding…' : 'Void and refund'}
            </button>
          )}

          {address && pos && (pos.yes > 0n || pos.no > 0n) && (
            <div className="position">
              <h2>Your position</h2>
              <p>YES {fmtToken(pos.yes)} · NO {fmtToken(pos.no)} dUSD{pos.claimed && ' · claimed'}</p>
              {settled && !pos.claimed && claimable > 0n && (
                <button disabled={!!busy} onClick={() => act('claim', 'claim', { user: address, id }, `Claimed ${fmtToken(claimable)} dUSD`)}>
                  {busy === 'claim' ? 'Claiming…' : `Claim ${fmtToken(claimable)} dUSD`}
                </button>
              )}
              {settled && !pos.claimed && claimable === 0n && <p className="muted">Nothing to claim on this outcome.</p>}
            </div>
          )}
        </section>

        <section className="card">
          <h2>Oracles for {m.asset}</h2>
          {!readings && <p className="muted">Reading oracles…</p>}
          {readings && (
            <table className="oracles">
              <thead><tr><th>Source</th><th>Price</th><th>Age</th><th /></tr></thead>
              <tbody>
                {readings.map((r, i) => (
                  <tr key={i}>
                    <td>{SOURCE_NAME[r.source.tag]}</td>
                    <td>{r.ok ? fmtPrice(r.price) : '—'}</td>
                    <td>{r.ok ? `${countdown(now + Math.max(0, now - Number(r.timestamp)), now)} ago` : '—'}</td>
                    <td><span className={`dot ${r.fresh ? 'fresh' : r.ok ? 'stale' : 'down'}`}>{r.fresh ? 'fresh' : r.ok ? 'stale' : 'no data'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h2>Guard verdict</h2>
          {settled && m.status.tag !== 'Void' ? (
            <p>
              Settled <b>{m.status.tag === 'ResolvedYes' ? 'YES' : 'NO'}</b> at {fmtPrice(m.settle_price)} from {m.settle_sources} sources
              (oldest reading {fmtTime(m.settle_timestamp)}).
            </p>
          ) : m.status.tag === 'Void' ? (
            <p>Void: every stake is refundable.</p>
          ) : typeof verdict === 'string' ? (
            <p className="warn">The guard would refuse right now: {verdict}</p>
          ) : verdict ? (
            <p>
              Median {fmtPrice(verdict.price)} from {verdict.sources} sources →{' '}
              <b className={verdict.yes ? 'yes-text' : 'no-text'}>{verdict.yes ? 'YES' : 'NO'}</b>
              {p === 'open' || p === 'locked' ? ' if it resolved now' : ''}
              {verdict.wide_spread && ' (sources disagree, but all are on the same side)'}.
            </p>
          ) : (
            <p className="muted">Asking the guard…</p>
          )}
          <p className="muted small">
            The guard drops stale sources, needs at least two fresh ones (one of them taken near resolve time), and
            refuses if they are more than 0.5% apart, unless all of them are on the same side of the threshold.
          </p>
        </section>
      </div>

      <section className="card">
        <h2>Transactions</h2>
        {txs.length === 0 && <p className="muted">No transactions found in the last ~7 days of RPC history.</p>}
        <table className="txs">
          <tbody>
            {txs.map((t) => (
              <tr key={t.hash + t.kind}>
                <td>{t.kind}</td>
                <td>{t.detail}</td>
                <td className="muted">{new Date(t.when).toLocaleString()}</td>
                <td><a href={`${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer">{short(t.hash)}</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

export default function MarketPage() {
  return (
    <Suspense fallback={<p className="muted">Loading…</p>}>
      <MarketView />
    </Suspense>
  );
}
