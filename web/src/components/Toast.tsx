'use client';

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { EXPLORER } from '@/lib/stellar';

interface Msg { id: number; kind: 'ok' | 'err'; text: string; hash?: string }
interface ToastApi { ok: (text: string, hash?: string) => void; err: (text: string) => void }

const Ctx = createContext<ToastApi>({ ok: () => {}, err: () => {} });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const push = useCallback((m: Omit<Msg, 'id'>) => {
    const id = Date.now() + Math.random();
    setMsgs((x) => [...x, { ...m, id }]);
    setTimeout(() => setMsgs((x) => x.filter((y) => y.id !== id)), m.kind === 'err' ? 12000 : 8000);
  }, []);
  const api: ToastApi = {
    ok: (text, hash) => push({ kind: 'ok', text, hash }),
    err: (text) => push({ kind: 'err', text }),
  };
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts">
        {msgs.map((m) => (
          <div key={m.id} className={`toast ${m.kind}`}>
            {m.text}
            {m.hash && (
              <> · <a href={`${EXPLORER}/tx/${m.hash}`} target="_blank" rel="noreferrer">view tx</a></>
            )}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
