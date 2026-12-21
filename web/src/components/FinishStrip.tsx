'use client';

import { useEffect, useRef, useState } from 'react';
import { fmtPrice, type SourceReading } from '@/lib/stellar';

/**
 * The photo-finish strip: every oracle reading placed on one price axis against the
 * market's line, so it is visible at a glance which side of the line the median is
 * on and how far apart the sources are.
 */
export interface FinishStripProps {
  readings: SourceReading[] | null;
  median?: bigint | null;
  threshold?: bigint;
  direction?: 'Above' | 'Below';
  settled?: { price: bigint; outcome: 'yes' | 'no' } | null;
  maxSpreadBps?: number;
  compact?: boolean;
}

interface Label { x: number; text: string; sub?: string; cls: string }

/** Give each label a row so that labels close together do not overlap. */
function lanes(items: Label[], gap: number): (Label & { lane: number })[] {
  const last: number[] = [];
  return [...items]
    .sort((a, b) => a.x - b.x)
    .map((it) => {
      let lane = last.findIndex((l) => it.x - l >= gap);
      if (lane === -1) lane = last.length;
      last[lane] = it.x;
      return { ...it, lane };
    });
}

const anchor = (x: number) => (x < 14 ? 'start' : x > 86 ? 'end' : 'mid');

export function FinishStrip({ readings, median, threshold, direction, settled, maxSpreadBps, compact }: FinishStripProps) {
  const ref = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width || 560));
    ro.observe(el);
    return () => ro.disconnect();
  }, [readings === null]);
  const live = (readings ?? []).filter((r) => r.ok);
  const values = [...live.map((r) => Number(r.price))];
  if (median) values.push(Number(median));
  if (threshold) values.push(Number(threshold));
  if (settled) values.push(Number(settled.price));

  if (readings === null) return <div className={`strip strip-loading${compact ? ' compact' : ''}`} aria-busy="true" />;
  if (values.length === 0) return <p className="strip-empty">No oracle has a price for this asset right now.</p>;

  const centre = Number(median ?? settled?.price ?? threshold ?? values[0]);
  const band = maxSpreadBps ? (centre * maxSpreadBps) / 10_000 : 0;
  let lo = Math.min(...values, centre - band / 2);
  let hi = Math.max(...values, centre + band / 2);
  const minSpan = Math.max(band * 2, centre * 0.004);
  if (hi - lo < minSpan) {
    const mid = (hi + lo) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  const pad = (hi - lo) * 0.14;
  lo -= pad;
  hi += pad;
  const x = (v: number | bigint) => ((Number(v) - lo) / (hi - lo)) * 100;

  const above: Label[] = live.map((r) => ({
    x: x(r.price),
    text: r.source.tag,
    sub: fmtPrice(r.price),
    cls: r.fresh ? 'fresh' : 'stale',
  }));
  const below: Label[] = [];
  if (threshold) below.push({ x: x(threshold), text: 'Line', sub: fmtPrice(threshold), cls: 'line' });
  if (settled) below.push({ x: x(settled.price), text: 'Settled', sub: fmtPrice(settled.price), cls: `settled ${settled.outcome}` });
  else if (median) below.push({ x: x(median), text: 'Median', sub: fmtPrice(median), cls: 'median' });

  // A label is about 160px wide; keep labels in one row only when they cannot touch.
  const gap = Math.min(60, (170 / width) * 100);
  const top = lanes(above, gap);
  const bottom = lanes(below, gap);
  const topRows = Math.max(1, ...top.map((l) => l.lane + 1));
  const bottomRows = bottom.length ? Math.max(...bottom.map((l) => l.lane + 1)) : 0;

  const tx = threshold ? x(threshold) : null;
  const yesRight = direction !== 'Below';
  const summary = [
    ...live.map((r) => `${r.source.tag} ${fmtPrice(r.price)}${r.fresh ? '' : ' (stale)'}`),
    median ? `median ${fmtPrice(median)}` : '',
    threshold ? `line ${fmtPrice(threshold)}, YES if ${yesRight ? 'above' : 'below'}` : '',
  ].filter(Boolean).join('; ');

  return (
    <figure
      ref={ref}
      className={`strip${compact ? ' compact' : ''}`}
      style={{ ['--top-rows' as string]: topRows, ['--bottom-rows' as string]: bottomRows }}
      role="img"
      aria-label={summary}
    >
      <div className="strip-labels top">
        {top.map((l) => (
          <span key={l.text} className={`strip-label ${l.cls} a-${anchor(l.x)}${l.lane ? ' raised' : ''}`} style={{ left: `${l.x}%`, ['--lane' as string]: l.lane }}>
            <b>{l.text}</b> {l.sub}
          </span>
        ))}
      </div>
      <div className="strip-track">
        {tx !== null && (
          <>
            <div className={`strip-side ${yesRight ? 'no' : 'yes'}`} style={{ left: 0, width: `${tx}%` }}>
              {!compact && tx > 12 && <span className="a-start">{yesRight ? 'NO' : 'YES'}</span>}
            </div>
            <div className={`strip-side ${yesRight ? 'yes' : 'no'}`} style={{ left: `${tx}%`, right: 0 }}>
              {!compact && tx < 88 && <span className="a-end">{yesRight ? 'YES' : 'NO'}</span>}
            </div>
          </>
        )}
        {band > 0 && median && (
          <div className="strip-band" style={{ left: `${x(Number(median) - band / 2)}%`, width: `${x(Number(median) + band / 2) - x(Number(median) - band / 2)}%` }} title={`Allowed spread: ${(maxSpreadBps! / 100).toFixed(2)}%`} />
        )}
        {tx !== null && <div className="strip-post" style={{ left: `${tx}%` }} />}
        {live.map((r) => (
          <div key={r.source.tag} className={`strip-tick ${r.fresh ? 'fresh' : 'stale'}`} style={{ left: `${x(r.price)}%` }} />
        ))}
        {median && !settled && <div className="strip-median" style={{ left: `${x(median)}%` }} />}
        {settled && <div className={`strip-settled ${settled.outcome}`} style={{ left: `${x(settled.price)}%` }} />}
      </div>
      {bottom.length > 0 && (
        <div className="strip-labels bottom">
          {bottom.map((l) => (
            <span key={l.text} className={`strip-label ${l.cls} a-${anchor(l.x)}${l.lane ? ' raised' : ''}`} style={{ left: `${l.x}%`, ['--lane' as string]: l.lane }}>
              <b>{l.text}</b> {l.sub}
            </span>
          ))}
        </div>
      )}
    </figure>
  );
}
