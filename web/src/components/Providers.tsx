'use client';

import type { ReactNode } from 'react';
import { WalletProvider } from './Wallet';
import { ToastProvider } from './Toast';
import { Header } from './Header';
import { NET, EXPLORER } from '@/lib/stellar';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <WalletProvider>
        <a href="#main" className="skip">Skip to content</a>
        <Header />
        <main id="main" className="main">{children}</main>
        <footer className="footer">
          <p>Testnet only. Demo dUSD has no value. Markets resolve from Reflector, RedStone and Chainlink with no human resolver.</p>
          <p className="footer-links">
            <a href={`${EXPLORER}/contract/${NET.market}`} target="_blank" rel="noreferrer">Market contract</a>
            <a href={`${EXPLORER}/contract/${NET.guard}`} target="_blank" rel="noreferrer">Price guard</a>
            <a href="https://github.com/rajatwasan/predict-stellar" target="_blank" rel="noreferrer">Source</a>
          </p>
        </footer>
      </WalletProvider>
    </ToastProvider>
  );
}
