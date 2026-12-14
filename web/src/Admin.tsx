import { useState } from 'react';
import { api, fmtIst } from './api';
import { useLoad, useAction } from './ui';
import { Pipeline } from './Pipeline';
import { StudentDetail } from './StudentDetail';
import { Outbox, Attention } from './Outbox';
import { Settings } from './Settings';
import { Simulators } from './Simulators';

const TABS = ['Pipeline', 'Needs attention', 'Outbox', 'Settings', 'Simulators'] as const;
type Tab = (typeof TABS)[number];

export function Admin() {
  const [tab, setTab] = useState<Tab>('Pipeline');
  const [studentId, setStudentId] = useState<string | null>(null);
  const clock = useLoad(() => api('/api/admin/clock'), [], 2000);
  const att = useLoad(() => api<any[]>('/api/admin/attention'), [], 4000);
  const act = useAction();
  const [custom, setCustom] = useState('');

  const go = (body: object) => act.run(async () => { await api('/api/admin/clock', { body }); clock.reload(); att.reload(); }, 'Time advanced');
  const open = (id: string | null) => { setStudentId(id); if (id) setTab('Pipeline'); };

  return (
    <>
      <header className="top">
        <h1>Alcovia Engine · Admin</h1>
        <div className="clockbar">
          <span className="time"><span className="dot" style={{ background: clock.data?.sending_window_open ? '#22c55e' : '#ef4444' }} />
            {clock.data?.ist ?? '…'} {clock.data?.sending_window_open ? '(sending window open)' : '(QUIET HOURS: no messages go out)'}</span>
          <span className="muted">fast-forward:</span>
          {[['+1h', 60], ['+4h', 240], ['+12h', 720], ['+1 day', 1440], ['+3 days', 4320]].map(([l, m]) => (
            <button key={l} className="btn sm" disabled={act.busy} onClick={() => go({ action: 'advance', minutes: m })}>{l}</button>))}
          <button className="btn sm" disabled={act.busy} onClick={() => go({ action: 'to_window_open' })}>→ next 8:00 AM</button>
          <input style={{ width: 170 }} type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} title="IST wall-clock" />
          <button className="btn sm" disabled={!custom || act.busy} onClick={() => go({ action: 'to_ist', ist: custom + ':00' })}>go (IST)</button>
          <button className="btn sm" disabled={act.busy} onClick={() => go({ action: 'reset' })} title="Back to the real clock">reset</button>
        </div>
      </header>
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => { setTab(t); setStudentId(null); }}>
            {t}{t === 'Needs attention' && att.data?.length ? ` (${att.data.length})` : ''}
          </button>))}
      </nav>
      <main>
        {act.error && <div className="err">{act.error}</div>}
        {tab === 'Pipeline' && (studentId ? <StudentDetail id={studentId} back={() => setStudentId(null)} onChange={() => { clock.reload(); att.reload(); }} /> : <Pipeline open={open} />)}
        {tab === 'Needs attention' && <Attention open={open} items={att.data ?? []} reload={att.reload} />}
        {tab === 'Outbox' && <Outbox open={open} />}
        {tab === 'Settings' && <Settings />}
        {tab === 'Simulators' && <Simulators open={open} />}
        <p className="muted small">Times shown in IST. Clock: {clock.data ? fmtIst(clock.data.now) : '…'} (offset {Math.round((clock.data?.offset_ms ?? 0) / 3600000 * 10) / 10}h from real time).</p>
      </main>
    </>
  );
}
