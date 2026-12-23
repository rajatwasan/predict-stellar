import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Barlow, Barlow_Condensed } from 'next/font/google';
import './globals.css';
import { Providers } from '@/components/Providers';

// Barlow: low-contrast grotesk drawn from road and rail signage; it stays legible at
// small sizes on dark screens. The condensed cut sets the board's figures.
const ui = Barlow({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-ui', display: 'swap' });
const figures = Barlow_Condensed({ subsets: ['latin'], weight: ['500', '600'], variable: '--font-figures', display: 'swap' });

export const metadata: Metadata = {
  title: 'Stellar Hedge: price markets resolved by three oracles',
  description: 'Yes/no hedging markets on Soroban, resolved by a guard that takes the median of Reflector, RedStone and Chainlink.',
};

export const viewport: Viewport = { themeColor: '#0b1612', colorScheme: 'dark' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${ui.variable} ${figures.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
