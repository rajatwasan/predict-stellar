'use client';

import type { ReactNode } from 'react';
import { WalletProvider } from './Wallet';
import { ToastProvider } from './Toast';
import { Header } from './Header';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <WalletProvider>
        <Header />
        <main className="main">{children}</main>
        <footer className="footer">
          Testnet only. Demo dUSD has no value. Markets resolve from Reflector, RedStone and Chainlink with no human resolver.
        </footer>
      </WalletProvider>
    </ToastProvider>
  );
}
