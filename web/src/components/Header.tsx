'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useWallet } from './Wallet';
import { EXPLORER, short, tokenClient, write } from '@/lib/stellar';
import { useToast } from './Toast';

export function Header() {
  const { address, connect, disconnect, signer } = useWallet();
  const toast = useToast();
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

  return (
    <header className="header">
      <Link href="/" className="brand">
        <span className="logo">◆</span> Stellar Hedge
        <span className="pill">testnet</span>
      </Link>
      <nav>
        <Link href="/">Markets</Link>
        <Link href="/create/">Create</Link>
        <Link href="/positions/">My positions</Link>
      </nav>
      <div className="wallet">
        {address ? (
          <>
            <button className="ghost" disabled={busy} onClick={faucet} title="Mint 1,000 demo dollars to your wallet">
              {busy ? 'Minting…' : 'Get 1,000 dUSD'}
            </button>
            <a className="addr" href={`${EXPLORER}/account/${address}`} target="_blank" rel="noreferrer">{short(address)}</a>
            <button className="ghost" onClick={disconnect}>Disconnect</button>
          </>
        ) : (
          <button onClick={() => connect().catch((e) => toast.err(String(e?.message ?? e)))}>Connect wallet</button>
        )}
      </div>
    </header>
  );
}
