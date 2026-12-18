'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useMarkets } from '@/components/useMarkets';
import { useNow } from '@/components/useNow';
import { useToast } from '@/components/Toast';
import { useWallet } from '@/components/Wallet';
import { fmtToken, marketClient, phase, PHASE_LABEL, question, read, write, type Market, type Position } from '@/lib/stellar';

interface Row { m: Market; pos: Position; claimable: bigint }

export default function PositionsPage() {
  const { address, signer, connect } = useWallet();
  const { markets, config, reload } = useMarkets(30000);
  const toast = useToast();
  const now = useNow();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    if (!address || !markets) return;
    const out: Row[] = [];
    for (const m of markets) {
      const pos = await read<Position>(marketClient(), 'get_position', { id: m.id, user: address });
      if (pos.yes === 0n && pos.no === 0n) continue;
      const claimable = await read<bigint>(marketClient(), 'claimable', { id: m.id, user: address });
      out.push({ m, pos, claimable });
    }
    setRows(out);
  }, [address, markets]);

  useEffect(() => { load(); }, [load]);

  async function claim(id: bigint) {
    setBusy(id.toString());
    try {
      const { hash } = await write(marketClient(address, signer), 'claim', { user: address, id });
      toast.ok(`Claimed from market #${id}`, hash);
      await reload();
    } catch (e) {
      toast.err((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  if (!address) return (
    <div><h1>My positions</h1><button onClick={() => connect().catch((e) => toast.err(e.message))}>Connect wallet</button></div>
  );

  const window = Number(config?.resolve_window ?? 3600n);
  const total = rows?.reduce((a, r) => a + r.claimable, 0n) ?? 0n;
  return (
    <div>
      <h1>My positions</h1>
      {total > 0n && <p className="highlight-text">{fmtToken(total)} dUSD ready to claim.</p>}
      {!rows && <p className="muted">Loading positions…</p>}
      {rows && rows.length === 0 && <p className="muted">No stakes yet. <Link href="/">Browse markets</Link>.</p>}
      {rows && rows.length > 0 && (
        <table className="positions">
          <thead><tr><th>Market</th><th>Status</th><th>YES</th><th>NO</th><th>Claimable</th><th /></tr></thead>
          <tbody>
            {rows.map(({ m, pos, claimable }) => {
              const p = phase(m, now, window);
              return (
                <tr key={m.id.toString()}>
                  <td><Link href={`/market/?id=${m.id}`}>{question(m)}</Link></td>
                  <td><span className={`badge ${p}`}>{PHASE_LABEL[p]}</span></td>
                  <td>{fmtToken(pos.yes)}</td>
                  <td>{fmtToken(pos.no)}</td>
                  <td>{pos.claimed ? 'claimed' : fmtToken(claimable)}</td>
                  <td>{!pos.claimed && claimable > 0n && (
                    <button disabled={!!busy} onClick={() => claim(m.id)}>{busy === m.id.toString() ? 'Claiming…' : 'Claim'}</button>
                  )}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
