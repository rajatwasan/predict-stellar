'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { NET, type Signer } from '@/lib/stellar';

interface WalletState {
  address: string;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  signer: Signer;
}

const Ctx = createContext<WalletState | null>(null);

// The kit touches `window`, so it is loaded only in the browser.
async function kit() {
  const [{ StellarWalletsKit }, { defaultModules }, { Networks }] = await Promise.all([
    import('@creit.tech/stellar-wallets-kit/sdk'),
    import('@creit.tech/stellar-wallets-kit/modules/utils'),
    import('@creit.tech/stellar-wallets-kit/types'),
  ]);
  if (!(globalThis as { __swk?: boolean }).__swk) {
    StellarWalletsKit.init({ modules: defaultModules(), network: Networks.TESTNET });
    (globalThis as { __swk?: boolean }).__swk = true;
  }
  return StellarWalletsKit;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState('');

  useEffect(() => {
    const saved = localStorage.getItem('predict.address');
    if (saved) {
      kit()
        .then((k) => k.getAddress())
        .then(({ address }) => setAddress(address || ''))
        .catch(() => localStorage.removeItem('predict.address'));
    }
  }, []);

  const connect = useCallback(async () => {
    const k = await kit();
    const { address } = await k.authModal();
    setAddress(address);
    localStorage.setItem('predict.address', address);
  }, []);

  const disconnect = useCallback(async () => {
    const k = await kit();
    await k.disconnect().catch(() => undefined);
    setAddress('');
    localStorage.removeItem('predict.address');
  }, []);

  const signer: Signer = useCallback(
    async (txXdr, opts) => {
      const k = await kit();
      return k.signTransaction(txXdr, { networkPassphrase: opts?.networkPassphrase ?? NET.networkPassphrase, address: opts?.address ?? address });
    },
    [address],
  );

  return <Ctx.Provider value={{ address, connect, disconnect, signer }}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWallet outside WalletProvider');
  return v;
}
