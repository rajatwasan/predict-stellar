'use client';

import { useCallback, useEffect, useState } from 'react';
import { marketClient, read, type Market, type MarketConfig } from '@/lib/stellar';

export function useMarkets(refreshMs = 15000) {
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [config, setConfig] = useState<MarketConfig | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const cfg = await read<MarketConfig>(marketClient(), 'config');
      const count = Number(await read<bigint>(marketClient(), 'market_count'));
      const all: Market[] = [];
      for (let start = 0; start < count; start += 50) {
        all.push(...(await read<Market[]>(marketClient(), 'markets', { start: BigInt(start), limit: 50 })));
      }
      setConfig(cfg);
      setMarkets(all.reverse());
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, refreshMs);
    return () => clearInterval(t);
  }, [load, refreshMs]);

  return { markets, config, error, reload: load };
}
