'use client';

import Link from 'next/link';
import { MarketCard } from '@/components/MarketCard';
import { useMarkets } from '@/components/useMarkets';
import { useNow } from '@/components/useNow';
import { phase } from '@/lib/stellar';

export default function MarketsPage() {
  const { markets, config, error } = useMarkets();
  const now = useNow();
  const window = Number(config?.resolve_window ?? 3600n);
  const groups = { open: [] as typeof markets & object, locked: [] as typeof markets & object, settled: [] as typeof markets & object };
  for (const m of markets ?? []) {
    const p = phase(m, now, window);
    if (p === 'open') groups.open.push(m);
    else if (p === 'locked' || p === 'resolving' || p === 'expired') groups.locked.push(m);
    else groups.settled.push(m);
  }
  return (
    <>
      <section className="hero">
        <h1>Hedge a price move. No human decides who wins.</h1>
        <p>
          Yes/no markets on Stellar that settle from the median of three oracles: Reflector, RedStone and Chainlink.
          If the oracles are stale or disagree across the line, the market refunds everyone.
        </p>
        <Link href="/create/" className="button">Open a market</Link>
      </section>
      {error && <p className="error">{error}</p>}
      {!markets && !error && <p className="muted">Loading markets…</p>}
      {markets && markets.length === 0 && <p className="muted">No markets yet. Create the first one.</p>}
      {([['Open', groups.open], ['Locked and resolving', groups.locked], ['Settled', groups.settled]] as const).map(
        ([title, list]) =>
          list.length > 0 && (
            <section key={title}>
              <h2>{title}</h2>
              <div className="grid">
                {list.map((m) => <MarketCard key={m.id.toString()} m={m} now={now} window={window} />)}
              </div>
            </section>
          ),
      )}
    </>
  );
}
