'use client';

import Link from 'next/link';
import { countdown, fmtToken, phase, PHASE_LABEL, question, type Market } from '@/lib/stellar';

export function PoolBar({ yes, no }: { yes: bigint; no: bigint }) {
  const total = yes + no;
  const pct = total > 0n ? Number((yes * 1000n) / total) / 10 : 50;
  return (
    <div className="poolbar" title={`YES ${fmtToken(yes)} / NO ${fmtToken(no)}`}>
      <div className="yes" style={{ width: `${pct}%` }} />
      <div className="no" style={{ width: `${100 - pct}%` }} />
    </div>
  );
}

export function MarketCard({ m, now, window }: { m: Market; now: number; window: number }) {
  const p = phase(m, now, window);
  const next = p === 'open' ? Number(m.lock_time) : p === 'locked' ? Number(m.resolve_time) : 0;
  return (
    <Link href={`/market/?id=${m.id}`} className="card market-card">
      <div className="row">
        <span className={`badge ${p}`}>{PHASE_LABEL[p]}</span>
        <span className="muted">#{m.id.toString()}</span>
      </div>
      <h3>{question(m)}</h3>
      <PoolBar yes={m.yes_pool} no={m.no_pool} />
      <div className="row muted small">
        <span>YES {fmtToken(m.yes_pool)} · NO {fmtToken(m.no_pool)} dUSD</span>
        {next > 0 && <span>{p === 'open' ? 'locks' : 'resolves'} in {countdown(next, now)}</span>}
      </div>
    </Link>
  );
}
