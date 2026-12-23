'use client';

import Link from 'next/link';
import { countdown, fmtPrice, fmtTime, fmtToken, phase, PHASE_LABEL, type Market, type Phase } from '@/lib/stellar';

/** What one dUSD on a side pays back if that side wins, before staking closes. */
export function pays(m: Pick<Market, 'yes_pool' | 'no_pool'>, side: 'yes' | 'no'): string {
  const total = m.yes_pool + m.no_pool;
  const s = side === 'yes' ? m.yes_pool : m.no_pool;
  return s > 0n ? `${(Number((total * 100n) / s) / 100).toFixed(2)}×` : '—';
}

export function PoolBar({ yes, no, label = true }: { yes: bigint; no: bigint; label?: boolean }) {
  const total = yes + no;
  const pct = total > 0n ? Number((yes * 1000n) / total) / 10 : 50;
  return (
    <div className="pool">
      <div className={`poolbar${total === 0n ? ' empty' : ''}`} role="img" aria-label={`YES ${fmtToken(yes)} dUSD, NO ${fmtToken(no)} dUSD`}>
        <div className="yes" style={{ width: `${pct}%` }} />
        <div className="no" style={{ width: `${100 - pct}%` }} />
      </div>
      {label && (
        <div className="pool-legend num">
          <span className="yes-text">YES {fmtToken(yes)}</span>
          <span className="no-text">NO {fmtToken(no)}</span>
        </div>
      )}
    </div>
  );
}

export function StatusTag({ p }: { p: Phase }) {
  return <span className={`tag ${p}`}>{PHASE_LABEL[p]}</span>;
}

export function nextEvent(m: Market, p: Phase): { label: string; at: number } | null {
  if (p === 'open') return { label: 'Staking closes', at: Number(m.lock_time) };
  if (p === 'locked') return { label: 'Resolves', at: Number(m.resolve_time) };
  return null;
}

export function MarketRow({ m, now, window }: { m: Market; now: number; window: number }) {
  const p = phase(m, now, window);
  const next = nextEvent(m, p);
  const settled = p === 'yes' || p === 'no';
  return (
    <Link href={`/market/?id=${m.id}`} className={`board-row ${p}`}>
      <span className="cell id num">#{m.id.toString()}</span>
      <span className="cell q">
        <span className="q-main">
          <span className="asset">{m.asset}</span>
          {m.direction.tag === 'Above' ? 'above' : 'below'} <b className="num">{fmtPrice(m.threshold)}</b>
        </span>
        <span className="q-sub">at {fmtTime(m.resolve_time)}</span>
      </span>
      <span className="cell status">
        <StatusTag p={p} />
        <span className="q-sub num">
          {next ? <>{next.label} in {countdown(next.at, now)}</> : settled ? <>at {fmtPrice(m.settle_price)}</> : p === 'void' ? 'stakes refundable' : p === 'resolving' ? 'anyone can resolve' : 'anyone can void'}
        </span>
      </span>
      <span className="cell poolcell"><PoolBar yes={m.yes_pool} no={m.no_pool} /></span>
      <span className={`cell pay yes num${p === 'yes' ? ' won' : ''}`}><small>YES pays</small>{pays(m, 'yes')}</span>
      <span className={`cell pay no num${p === 'no' ? ' won' : ''}`}><small>NO pays</small>{pays(m, 'no')}</span>
    </Link>
  );
}

export function BoardHead() {
  return (
    <div className="board-head" aria-hidden="true">
      <span>#</span><span>Question</span><span>Status</span><span>Pool (dUSD)</span><span className="r">YES pays</span><span className="r">NO pays</span>
    </div>
  );
}
