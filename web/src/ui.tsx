import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Load data and re-poll it (the admin panel is a live view). */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = [], pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const fnRef = useRef(fn); fnRef.current = fn;
  const reload = () => fnRef.current().then((d) => { setData(d); setError(''); }).catch((e) => setError(String(e.message ?? e)));
  useEffect(() => {
    reload();
    if (!pollMs) return;
    const h = setInterval(reload, pollMs);
    return () => clearInterval(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, reload };
}

const TONE: Record<string, string> = {
  delivered: 'ok', sent: 'info', queued: 'warn', sending: 'warn', failed: 'bad', bounced: 'bad', cancelled: 'gray',
  awaiting_parent_form: 'warn', awaiting_app_install: 'warn', onboarding: 'info', active: 'ok',
  pending: 'warn', running: 'info', done: 'ok', dead: 'bad', scheduled: 'info', completed: 'ok', missed: 'bad',
};
export const Chip = ({ children, tone }: { children: ReactNode; tone?: string }) => <span className={`chip ${tone ?? ''}`}>{children}</span>;
export const StatusChip = ({ s }: { s: string }) => <Chip tone={TONE[s] ?? 'gray'}>{s.replaceAll('_', ' ')}</Chip>;
export const Err = ({ e }: { e?: string }) => (e ? <div className="err">{e}</div> : null);
export const Card = ({ title, children, right }: { title?: string; children: ReactNode; right?: ReactNode }) => (
  <div className="card">{(title || right) && <div className="flex" style={{ justifyContent: 'space-between', marginBottom: 8 }}><h3 style={{ margin: 0 }}>{title}</h3>{right}</div>}{children}</div>
);

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const run = async (fn: () => Promise<unknown>, okMsg = 'Done') => {
    setBusy(true); setError(''); setOk('');
    try { await fn(); setOk(okMsg); } catch (e: any) { setError(String(e.message ?? e)); } finally { setBusy(false); }
  };
  return { busy, error, ok, run };
}
