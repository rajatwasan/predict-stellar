import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from '@/components/Providers';

export const metadata: Metadata = {
  title: 'Stellar Hedge: price markets resolved by three oracles',
  description: 'Yes/no hedging markets on Soroban, resolved by a guard that takes the median of Reflector, RedStone and Chainlink.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
