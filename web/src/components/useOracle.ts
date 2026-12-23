'use client';

import { useEffect, useState } from 'react';
import { GUARD_ERRORS, guardClient, read, type SourceReading } from '@/lib/stellar';

export interface GuardPrice { price: bigint; timestamp: bigint; sources: number }
export interface AssetConfig { min_sources: number; max_spread_bps: number }

export interface OracleState {
  readings: SourceReading[] | null;
  /** The guard's median, or the reason it refuses one right now. */
  median: GuardPrice | string | null;
  config: AssetConfig | null;
}

/** Live readings, median and limits the price guard holds for one asset. */
export function useOracle(asset: string | undefined, refreshMs = 30000): OracleState {
  const [state, setState] = useState<OracleState>({ readings: null, median: null, config: null });

  useEffect(() => {
    if (!asset) return;
    // Set to false when the asset changes or the component unmounts, so an answer
    // that arrives late for the previous asset never overwrites the current one.
    let current = true;
    const load = async () => {
      const [readings, median, config] = await Promise.all([
        read<SourceReading[]>(guardClient(), 'readings', { asset }).catch(() => [] as SourceReading[]),
        read<GuardPrice>(guardClient(), 'price', { asset }, GUARD_ERRORS).catch((e) => (e as Error).message),
        read<AssetConfig>(guardClient(), 'asset_config', { asset }).catch(() => null),
      ]);
      if (current) setState({ readings, median, config });
    };
    setState({ readings: null, median: null, config: null });
    load();
    const t = setInterval(load, refreshMs);
    return () => {
      current = false;
      clearInterval(t);
    };
  }, [asset, refreshMs]);

  return state;
}

/** Spread of the fresh readings (max minus min), in basis points of their median. */
export function spreadBps(readings: SourceReading[] | null): number | null {
  const fresh = (readings ?? []).filter((r) => r.fresh).map((r) => r.price).sort((a, b) => (a < b ? -1 : 1));
  if (fresh.length < 2) return null;
  const mid = fresh.length % 2 ? fresh[(fresh.length - 1) / 2] : (fresh[fresh.length / 2 - 1] + fresh[fresh.length / 2]) / 2n;
  if (mid === 0n) return null;
  return Number(((fresh[fresh.length - 1] - fresh[0]) * 1_000_000n) / mid) / 100; // 1e6/100 = 1e4 per unit: bps
}
