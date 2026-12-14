export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; session?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const adminToken = localStorage.getItem('adminToken');
  if (adminToken) headers['x-admin-token'] = adminToken;
  if (opts.session) headers['authorization'] = 'Bearer ' + opts.session;
  const res = await fetch(path, { method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'), headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401 && path.startsWith('/api/admin')) {
      const t = window.prompt('Admin token required');
      if (t) { localStorage.setItem('adminToken', t); return api<T>(path, opts); }
    }
    const msg = data?.problems ? `${data.error}:\n- ${data.problems.join('\n- ')}` : (data?.error ?? res.statusText);
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
  return data as T;
}

export const fmtIst = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' IST' : '—';

export function dur(mins: number) {
  if (mins < 60) return `${mins}m`;
  if (mins < 48 * 60) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
}
