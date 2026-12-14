import { Fragment, useState } from 'react';
import { api, fmtIst } from './api';
import { useLoad, StatusChip, Chip, Err, useAction } from './ui';

/** Make links inside mock messages clickable, so a demo can "tap" the parent link. */
function linkify(text: string) {
  return text.split(/(https?:\/\/\S+)/g).map((p, i) => (/^https?:\/\//.test(p) ? <a key={i} href={p} target="_blank" rel="noreferrer">{p}</a> : p));
}

export function NotifTable({ rows, open, showStudent = true }: { rows: any[]; open?: (id: string) => void; showStudent?: boolean }) {
  const [sel, setSel] = useState<string | null>(null);
  return (
    <table>
      <thead><tr>{showStudent && <th>Student</th>}<th>To</th><th>Message</th><th>Channel</th><th>Status</th><th>Scheduled</th><th>Sent</th><th>Tries</th></tr></thead>
      <tbody>
        {rows.map((n) => (
          <Fragment key={n.id}>
            <tr className="click" onClick={() => setSel(sel === n.id ? null : n.id)}>
              {showStudent && <td><a onClick={(e) => { e.stopPropagation(); open?.(n.student_id); }}>{n.student_name}</a></td>}
              <td>{n.recipient_role}<div className="muted small mono">{n.to_address}</div></td>
              <td>{n.template_key}<div className="muted small">{n.kind}</div></td>
              <td><Chip tone="gray">{n.channel}</Chip>{n.fell_back && <div className="muted small">fell back</div>}</td>
              <td><StatusChip s={n.status} />{n.error && <div className="small" style={{ color: 'var(--bad)' }}>{n.error}</div>}</td>
              <td className="small">{fmtIst(n.scheduled_for)}</td>
              <td className="small">{fmtIst(n.sent_at)}</td>
              <td>{n.attempts}</td>
            </tr>
            {sel === n.id && <tr><td colSpan={8} className="wrapcell">{n.subject && <b>{n.subject}</b>}<div className="bubble">{linkify(n.body)}</div></td></tr>}
          </Fragment>))}
        {rows.length === 0 && <tr><td colSpan={8} className="muted">Nothing here.</td></tr>}
      </tbody>
    </table>
  );
}

export function Outbox({ open }: { open: (id: string) => void }) {
  const [status, setStatus] = useState('');
  const list = useLoad(() => api<any[]>('/api/admin/outbox' + (status ? `?status=${status}` : '')), [status], 3000);
  return (
    <>
      <div className="flex" style={{ marginBottom: 10 }}>
        <b>Outbox</b><span className="muted small">everything the system sent (or will send). Click a row to read the message. This doubles as the mock SMS/WhatsApp/email inbox.</span>
        <select style={{ width: 160, marginLeft: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">all statuses</option>
          {['queued', 'sending', 'sent', 'delivered', 'failed', 'bounced', 'cancelled'].map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>
      <Err e={list.error} />
      <NotifTable rows={list.data ?? []} open={open} />
    </>
  );
}

const LABEL: Record<string, string> = { failed_send: 'Failed send', invalid_number: 'Invalid number', bounced_email: 'Bounced email', stuck: 'Stuck', escalated: 'Escalated', invalid_webhook: 'Bad webhook', dead_job: 'Dead job', held_paused: 'Held (paused)' };

export function Attention({ items, open, reload }: { items: any[]; open: (id: string) => void; reload: () => void }) {
  const act = useAction();
  return (
    <>
      <div className="flex" style={{ marginBottom: 10 }}><b>Needs attention</b><span className="muted small">failed sends, bounced emails, invalid numbers, stuck/escalated students, bad webhooks</span></div>
      <Err e={act.error} />
      <table>
        <thead><tr><th>Issue</th><th>Student</th><th>Detail</th><th></th></tr></thead>
        <tbody>
          {items.map((a, i) => (
            <tr key={i}>
              <td><Chip tone={a.severity === 'high' ? 'bad' : 'warn'}>{LABEL[a.type] ?? a.type}</Chip></td>
              <td>{a.studentId ? <a onClick={() => open(a.studentId)}>{a.studentName}</a> : '—'}</td>
              <td className="wrapcell" style={{ maxWidth: 480 }}>{a.detail}</td>
              <td>{a.ref && <button className="btn sm" onClick={() => act.run(async () => { await api(`/api/admin/notifications/${a.ref}/resolve`, { method: 'POST', body: {} }); reload(); })}>Mark handled</button>}</td>
            </tr>))}
          {items.length === 0 && <tr><td colSpan={4} className="muted">All clear. 🎉</td></tr>}
        </tbody>
      </table>
    </>
  );
}
