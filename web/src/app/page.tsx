'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { BoardHead, MarketRow } from '@/components/MarketCard';
import { FinishStrip } from '@/components/FinishStrip';
import { Plus } from '@/components/Icons';
import { spreadBps, useOracle } from '@/components/useOracle';
import { useMarkets } from '@/components/useMarkets';
import { useNow } from '@/components/useNow';
import { fmtPrice, guardClient, phase, read, type Market } from '@/lib/stellar';

function OracleBoard() {
  const [assets, setAssets] = useState<string[] | null>(null);
  const [asset, setAsset] = useState('BTC');
  useEffect(() => {
    read<string[]>(guardClient(), 'assets')
      .then((a) => { setAssets(a); if (a.length && !a.includes('BTC')) setAsset(a[0]); })
      .catch(() => setAssets([]));
  }, []);
  const { readings, median, config } = useOracle(asset);
  const spread = spreadBps(readings);
  const fresh = (readings ?? []).filter((r) => r.fresh).length;

  return (
    <section className="panel oracle-board" aria-labelledby="ob-title">
      <div className="panel-head">
        <h2 id="ob-title">The guard, live</h2>
        <div className="seg" role="tablist" aria-label="Asset">
          {(assets ?? [asset]).map((a) => (
            <button key={a} role="tab" aria-selected={a === asset} className={a === asset ? 'on' : ''} onClick={() => setAsset(a)}>{a}</button>
          ))}
        </div>
      </div>
      <div className="ob-figure">
        <div className="ob-median">
          <span className="label">Median {asset}</span>
          <span className="big num">{typeof median === 'object' && median ? fmtPrice(median.price) : median === null ? '…' : '—'}</span>
          <span className={`ob-state ${typeof median === 'string' ? 'refuse' : 'ok'}`}>
            {median === null ? 'Reading oracles…' : typeof median === 'string' ? `Would refuse: ${median}` : `Would settle from ${median.sources} of ${readings?.length ?? 3} sources`}
          </span>
        </div>
        <dl className="ob-stats num">
          <div><dt>Fresh sources</dt><dd>{readings ? `${fresh} / ${readings.length}` : '…'}{config && <small> min {config.min_sources}</small>}</dd></div>
          <div><dt>Spread</dt><dd>{spread === null ? '—' : `${(spread / 100).toFixed(2)}%`}{config && <small> max {(config.max_spread_bps / 100).toFixed(2)}%</small>}</dd></div>
        </dl>
      </div>
      <FinishStrip
        readings={readings}
        median={typeof median === 'object' && median ? median.price : null}
        maxSpreadBps={config?.max_spread_bps}
      />
      <p className="fine">
        The shaded band is the widest spread the guard accepts. Sources outside their max age count as stale and are left out.
      </p>
    </section>
  );
}

function Board({ title, list, now, window }: { title: string; list: Market[]; now: number; window: number }) {
  if (!list.length) return null;
  return (
    <section className="board-group" aria-label={title}>
      <h2 className="group-title">{title} <span className="count num">{list.length}</span></h2>
      <div className="board">
        <BoardHead />
        {list.map((m) => <MarketRow key={m.id.toString()} m={m} now={now} window={window} />)}
      </div>
    </section>
  );
}

export default function MarketsPage() {
  const { markets, config, error } = useMarkets();
  const now = useNow();
  const window = Number(config?.resolve_window ?? 3600n);
  const groups = { open: [] as Market[], locked: [] as Market[], settled: [] as Market[] };
  for (const m of markets ?? []) {
    const p = phase(m, now, window);
    if (p === 'open') groups.open.push(m);
    else if (p === 'locked' || p === 'resolving' || p === 'expired') groups.locked.push(m);
    else groups.settled.push(m);
  }

  return (
    <>
      <div className="intro">
        <section className="thesis">
          <h1>Hedge a price move. No human decides who wins.</h1>
          <p className="lede">
            Yes/no markets on Stellar that settle from the median of three oracles: Reflector, RedStone and Chainlink.
            If the oracles are stale or disagree across the line, the market refunds everyone.
          </p>
          <div className="actions">
            <Link href="/create/" className="btn primary"><Plus /> Open a market</Link>
            <Link href="/positions/" className="btn quiet">My positions</Link>
          </div>
        </section>
        <OracleBoard />
      </div>

      <div className="boards">
        {error && <p className="notice err">Could not load markets: {error}</p>}
        {!markets && !error && (
          <div className="board" aria-busy="true">
            <BoardHead />
            {[0, 1, 2].map((i) => <div key={i} className="board-row skeleton" />)}
          </div>
        )}
        {markets && markets.length === 0 && (
          <div className="empty">
            <h2>No markets yet</h2>
            <p>The fastest way to see one settle is a 10-minute demo market: it locks in 5 minutes and the guard resolves it 5 minutes later.</p>
            <Link href="/create/" className="btn primary">Create a demo market</Link>
          </div>
        )}
        <Board title="Open for staking" list={groups.open} now={now} window={window} />
        <Board title="Locked and resolving" list={groups.locked} now={now} window={window} />
        <Board title="Settled" list={groups.settled} now={now} window={window} />
      </div>
    </>
  );
}
