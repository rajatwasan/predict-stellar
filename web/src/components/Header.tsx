'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { useWallet } from './Wallet';
import { EXPLORER, short, tokenClient, write } from '@/lib/stellar';
import { useToast } from './Toast';
import { Mark } from './Icons';

const NAV = [
  { href: '/', label: 'Markets' },
  { href: '/create/', label: 'Create' },
  { href: '/positions/', label: 'My positions' },
];

export function Header() {
  const { address, connect, disconnect, signer } = useWallet();
  const toast = useToast();
  const path = usePathname();
  const [busy, setBusy] = useState(false);

  async function faucet() {
    setBusy(true);
    try {
      const { hash } = await write(tokenClient(address, signer), 'faucet', { to: address });
      toast.ok('Received 1,000 dUSD', hash);
    } catch (e) {
      toast.err((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const current = (href: string) => (href === '/' ? path === '/' || path.startsWith('/market') : path.startsWith(href.replace(/\/$/, '')));

  return (
    <header className="header">
      <div className="header-inner">
        <Link href="/" className="brand">
          <Mark />
          <span>Stellar Hedge</span>
          <span className="net-tag">Testnet</span>
        </Link>
        <nav aria-label="Main">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} aria-current={current(n.href) ? 'page' : undefined}>{n.label}</Link>
          ))}
        </nav>
        <div className="wallet">
          {address ? (
            <>
              <button className="btn quiet" disabled={busy} onClick={faucet} title="Mint 1,000 demo dollars to your wallet">
                {busy ? 'Minting…' : 'Get 1,000 dUSD'}
              </button>
              <a className="addr" href={`${EXPLORER}/account/${address}`} target="_blank" rel="noreferrer" title="View account on Stellar Expert">
                <span className="addr-dot" aria-hidden="true" />{short(address)}
              </a>
              <button className="btn quiet" onClick={disconnect}>Disconnect</button>
            </>
          ) : (
            <button className="btn primary" onClick={() => connect().catch((e) => toast.err(String(e?.message ?? e)))}>Connect wallet</button>
          )}
        </div>
      </div>
    </header>
  );
}
