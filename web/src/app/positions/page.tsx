'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { StatusTag } from '@/components/MarketCard';
import { useMarkets } from '@/components/useMarkets';
import { useNow } from '@/components/useNow';
import { useToast } from '@/components/Toast';
import { useWallet } from '@/components/Wallet';
import { fmtPrice, fmtToken, marketClient, phase, read, write, type Market, type Position } from '@/lib/stellar';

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
    <div className="positions">
      <header className="page-head"><h1>My positions</h1></header>
      <div className="empty">
        <h2>Connect a wallet to see your stakes</h2>
        <p>Your stakes, payouts and anything ready to claim show up here. Use a wallet set to testnet.</p>
        <button className="btn primary" onClick={() => connect().catch((e) => toast.err(e.message))}>Connect wallet</button>
      </div>
    </div>
  );

  const window = Number(config?.resolve_window ?? 3600n);
  const ready = rows?.reduce((a, r) => a + (r.pos.claimed ? 0n : r.claimable), 0n) ?? 0n;
  const staked = rows?.reduce((a, r) => a + r.pos.yes + r.pos.no, 0n) ?? 0n;

  return (
    <div className="positions">
      <header className="page-head"><h1>My positions</h1></header>
      {rows && rows.length > 0 && (
        <dl className="summary num">
          <div><dt>Markets</dt><dd>{rows.length}</dd></div>
          <div><dt>Total staked</dt><dd>{fmtToken(staked)} <small>dUSD</small></dd></div>
          <div className={ready > 0n ? 'ready' : ''}><dt>Ready to claim</dt><dd>{fmtToken(ready)} <small>dUSD</small></dd></div>
        </dl>
      )}
      {!rows && <div className="panel"><div className="skeleton line w70" /><div className="skeleton line w40" /></div>}
      {rows && rows.length === 0 && (
        <div className="empty">
          <h2>No stakes yet</h2>
          <p>Get 1,000 demo dUSD from the button in the header, then stake YES or NO on any open market.</p>
          <Link href="/" className="btn primary">Browse markets</Link>
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="panel flush">
          <div className="table-scroll">
            <table className="data">
              <thead><tr><th scope="col">Market</th><th scope="col">Status</th><th scope="col" className="r">YES</th><th scope="col" className="r">NO</th><th scope="col" className="r">Payout</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
              <tbody>
                {rows.map(({ m, pos, claimable }) => {
                  const p = phase(m, now, window);
                  return (
                    <tr key={m.id.toString()}>
                      <th scope="row">
                        <Link href={`/market/?id=${m.id}`} className="pos-q">
                          <span className="asset">{m.asset}</span> {m.direction.tag === 'Above' ? 'above' : 'below'} <span className="num">{fmtPrice(m.threshold)}</span>
                          <span className="muted num"> #{m.id.toString()}</span>
                        </Link>
                      </th>
                      <td><StatusTag p={p} /></td>
                      <td className="r num">{fmtToken(pos.yes)}</td>
                      <td className="r num">{fmtToken(pos.no)}</td>
                      <td className="r num">{pos.claimed ? 'claimed' : p === 'yes' || p === 'no' || p === 'void' ? fmtToken(claimable) : '—'}</td>
                      <td className="r">{!pos.claimed && claimable > 0n && (
                        <button className="btn primary small" disabled={!!busy} onClick={() => claim(m.id)}>{busy === m.id.toString() ? 'Claiming…' : 'Claim'}</button>
                      )}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
