import { api, dur } from './api';
import { useLoad, StatusChip, Chip, Err } from './ui';
import { GrantTrial } from './GrantTrial';

export function Pipeline({ open }: { open: (id: string) => void }) {
  const list = useLoad(() => api<any[]>('/api/admin/students'), [], 3000);
  const m = useLoad(() => api('/api/admin/metrics'), [], 5000);
  const f = m.data?.funnel;
  const pct = (a?: number, b?: number) => (b ? Math.round(((a ?? 0) / b) * 100) + '%' : '—');
  return (
    <>
      <div className="grid3" style={{ marginBottom: 16 }}>
        <div className="stat"><span className="muted small">Entered</span><b>{f?.entered ?? 0}</b></div>
        <div className="stat"><span className="muted small">Parent form done</span><b>{f?.form_submitted ?? 0}</b><span className="muted small">{pct(f?.form_submitted, f?.entered)} of entered · avg {m.data?.timing?.hours_to_form ?? '—'}h</span></div>
        <div className="stat"><span className="muted small">App logged in</span><b>{f?.first_login ?? 0}</b><span className="muted small">{pct(f?.first_login, f?.form_submitted)} of form · avg {m.data?.timing?.hours_form_to_login ?? '—'}h</span></div>
        <div className="stat"><span className="muted small">Onboarded</span><b>{f?.onboarding_completed ?? 0}</b><span className="muted small">{pct(f?.onboarding_completed, f?.first_login)} of logins · {f?.escalated ?? 0} escalations</span></div>
      </div>
      <GrantTrial open={open} onGranted={() => { list.reload(); m.reload(); }} />
      <Err e={list.error} />
      <table>
        <thead><tr><th>Student</th><th>Stage</th><th>Stuck for</th><th>Parent</th><th>CRO</th><th>Reminders</th><th>Flags</th></tr></thead>
        <tbody>
          {list.data?.map((s) => (
            <tr key={s.id} className="click" onClick={() => open(s.id)}>
              <td><b>{s.name}</b><div className="muted small">{s.trigger_source === 'trial' ? 'trial' : 'paid'}</div></td>
              <td><StatusChip s={s.stage} /></td>
              <td>{s.stage === 'active' ? <span className="muted">—</span> : dur(s.stuck_minutes)}</td>
              <td>{s.parent_name}<div className="muted small mono">{s.parent_phone}</div></td>
              <td>{s.cro_name}</td>
              <td>{s.stage === 'active' ? '—' : s.reminders_this_stage}</td>
              <td className="flex">
                {s.paused && <Chip tone="gray">paused</Chip>}
                {s.stage === 'awaiting_app_install' && s.apk_opened && <Chip tone="info">link opened, not logged in</Chip>}
                {s.escalated && <Chip tone="bad">escalated</Chip>}
                {s.failed_sends > 0 && <Chip tone="bad">{s.failed_sends} failed send{s.failed_sends > 1 ? 's' : ''}</Chip>}
              </td>
            </tr>))}
          {list.data?.length === 0 && <tr><td colSpan={7} className="muted">No students yet. Click “+ Grant trial” above, or use the Simulators tab to send a test payment.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
