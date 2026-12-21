'use client';

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { EXPLORER } from '@/lib/stellar';
import { Alert, Check, Close, External } from './Icons';

interface Msg { id: number; kind: 'ok' | 'err'; text: string; hash?: string }
interface ToastApi { ok: (text: string, hash?: string) => void; err: (text: string) => void }

const Ctx = createContext<ToastApi>({ ok: () => {}, err: () => {} });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const dismiss = useCallback((id: number) => setMsgs((x) => x.filter((y) => y.id !== id)), []);
  const push = useCallback((m: Omit<Msg, 'id'>) => {
    const id = Date.now() + Math.random();
    setMsgs((x) => [...x, { ...m, id }]);
    setTimeout(() => dismiss(id), m.kind === 'err' ? 12000 : 8000);
  }, [dismiss]);
  const api: ToastApi = {
    ok: (text, hash) => push({ kind: 'ok', text, hash }),
    err: (text) => push({ kind: 'err', text }),
  };
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {msgs.map((m) => (
          <div key={m.id} className={`toast ${m.kind}`}>
            <span className="toast-icon">{m.kind === 'ok' ? <Check /> : <Alert />}</span>
            <span className="toast-text">
              {m.text}
              {m.hash && (
                <> <a href={`${EXPLORER}/tx/${m.hash}`} target="_blank" rel="noreferrer">View transaction <External /></a></>
              )}
            </span>
            <button className="toast-close" onClick={() => dismiss(m.id)} aria-label="Dismiss"><Close /></button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
