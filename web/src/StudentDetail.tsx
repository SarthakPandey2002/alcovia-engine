import { useState } from 'react';
import { api, fmtIst, dur } from './api';
import { useLoad, StatusChip, Chip, Card, Err, useAction } from './ui';
import { NotifTable } from './Outbox';

const EVENT_LABEL: Record<string, string> = {
  student_entered: 'Entered pipeline', parent_link_issued: 'Parent form link issued', chain_started: 'Reminder chain started', reminder_sent: 'Reminder sent',
  escalated: 'ESCALATED to CRO', form_submitted: 'Parent submitted form', apk_link_opened: 'App link opened', first_login: 'First app login',
  onboarding_completed: 'Onboarding questions completed', paused: 'Automation paused', resumed: 'Automation resumed', manual_resend: 'Manual resend (admin override)', contact_updated: 'Contact details edited', inactivity_escalated: 'INACTIVITY escalated to CRO (nudges stopped)', student_unreachable: 'Student has no contact details — parent nudged instead',
};

export function StudentDetail({ id, back, onChange }: { id: string; back: () => void; onChange: () => void }) {
  const d = useLoad(() => api(`/api/admin/students/${id}`), [id], 2500);
  const act = useAction();
  const [bypass, setBypass] = useState(false);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [mentor, setMentor] = useState('Mentor Priya');
  const [inMin, setInMin] = useState(60);
  if (!d.data) return <Err e={d.error || 'Loading…'} />;
  const { student: s, events, notifications, jobs, answers, logs, sessions, parentForm, entry, journey } = d.data;
  const step = s.stage === 'awaiting_parent_form' ? 'parent_form' : s.stage === 'awaiting_app_install' ? 'app_install' : null;
  const doit = (fn: () => Promise<unknown>, msg: string) => act.run(async () => { await fn(); await d.reload(); onChange(); }, msg);

  return (
    <>
      <a onClick={back}>← Pipeline</a>
      <h2 style={{ margin: '8px 0 4px' }}>{s.name} <StatusChip s={s.stage} /> {s.paused && <Chip tone="gray">paused</Chip>}</h2>
      <div className="muted">In this stage for <b>{dur(s.stuck_minutes)}</b> (since {fmtIst(s.stage_since)}) · CRO {s.cro_name} · parent {s.parent_name} <span className="mono">{s.parent_phone}</span> {s.parent_email} {s.student_phone && <>· student <span className="mono">{s.student_phone}</span></>}</div>
      <Err e={act.error} />{act.ok && <div className="okmsg">{act.ok}</div>}

      <Card title="How this student entered">
        <div>
          {entry.source === 'payment'
            ? <><Chip tone="ok">paid</Chip> Razorpay payment <span className="mono">{entry.ref}</span></>
            : <><Chip tone="gray">trial</Chip> Trial granted by an admin <span className="mono muted small">(request {entry.ref})</span></>}
          <span className="muted"> · entered {fmtIst(s.created_at)}</span>
        </div>
        {entry.triggers.map((t: any) => (
          <div className="muted small" key={t.source + t.external_id} style={{ marginTop: 4 }}>
            {t.source === 'razorpay' ? 'Webhook' : 'Trial request'} <span className="mono">{t.external_id}</span> received {t.deliveries}×
            {t.deliveries > 1 ? <b> → {t.deliveries - 1} duplicate{t.deliveries > 2 ? 's' : ''} ignored, onboarding started once</b> : ' → processed once'}
          </div>))}
      </Card>

      <Card title="Controls (manual overrides)">
        <div className="flex">
          {s.paused
            ? <button className="btn primary" onClick={() => doit(() => api(`/api/admin/students/${id}/resume`, { body: {} }), 'Automation resumed')}>Resume automation</button>
            : <button className="btn" onClick={() => doit(() => api(`/api/admin/students/${id}/pause`, { body: {} }), 'Automation paused; queued reminders cancelled')}>Pause automation</button>}
          {step && <button className="btn" onClick={() => doit(() => api(`/api/admin/students/${id}/resend`, { body: { step, bypass_quiet_hours: bypass } }), 'Resent')}>
            Resend: {step === 'parent_form' ? 'parent form link' : 'app download link'}</button>}
          {step && <label style={{ margin: 0, display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" style={{ width: 'auto' }} checked={bypass} onChange={(e) => setBypass(e.target.checked)} />send even in quiet hours</label>}
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <div><label>Fix parent phone</label><input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91…" /></div>
          <div><label>Fix parent email</label><input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" /></div>
          <div style={{ alignSelf: 'end', flex: '0 0 auto' }}><button className="btn" disabled={!phone && !email} onClick={() => doit(() => api(`/api/admin/students/${id}/contact`, { method: 'PATCH', body: { ...(phone && { parent_phone: phone }), ...(email && { parent_email: email }) } }).then(() => { setPhone(''); setEmail(''); }), 'Contact updated — now use Resend')}>Save contact</button></div>
        </div>
      </Card>

      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 380px' }}>
          <Card title="Timeline (this is what the stage is derived from)">
            <div className="timeline">
              {events.map((e: any) => (
                <div className="ev" key={e.id}>
                  <b>{EVENT_LABEL[e.type] ?? e.type}</b> {e.type === 'reminder_sent' && <span className="muted">#{e.data.n} ({e.data.step})</span>}
                  <div className="muted small">{fmtIst(e.at)}</div>
                </div>))}
            </div>
          </Card>
          <Card title="Scheduled / past jobs">
            <table><tbody>
              {jobs.map((j: any) => <tr key={j.id}><td>{j.kind}{j.payload?.n ? ` #${j.payload.n}` : ''}{j.payload?.step ? <span className="muted small"> ({j.payload.step})</span> : ''}</td><td className="small">{fmtIst(j.run_at)}</td><td><StatusChip s={j.status} /></td></tr>)}
              {jobs.length === 0 && <tr><td className="muted">none</td></tr>}
            </tbody></table>
          </Card>
        </div>
        <div style={{ flex: '1 1 380px' }}>
          <Card title="Onboarding questions (what the engine asked, and why)" right={journey && <span className="muted small">question set v{journey.version}</span>}>
            {!journey && <span className="muted">Not started: the student has not logged in to the app yet.</span>}
            {journey?.items.map((it: any) => (
              <div key={it.id} style={{ padding: '4px 0', borderBottom: '1px solid #eef0f4' }}>
                {it.status === 'answered' && <><span className="muted">{it.text}</span><div><b>{it.answer}</b></div></>}
                {it.status === 'skipped' && <><span className="muted" style={{ textDecoration: 'line-through' }}>{it.text}</span><div className="small muted">Skipped: {it.reason}.</div></>}
                {it.status === 'next' && <><span>{it.text}</span><div className="small"><Chip tone="warn">waiting for the student to answer</Chip></div></>}
                {it.status === 'later' && <span className="muted">{it.text} <span className="small">(not reached yet)</span></span>}
              </div>))}
            {journey?.content.length > 0 && <div className="small muted" style={{ marginTop: 6 }}>Info cards shown to the student: {journey.content.join(' · ')}</div>}
          </Card>
          {parentForm && <Card title="Parent form"><pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{JSON.stringify(parentForm.answers, null, 1)}</pre></Card>}
          <Card title="Study logs & mentor sessions">
            {logs.map((l: any) => <div key={l.log_date}>{l.log_date}: <b>{l.hours}h</b> {l.note}</div>)}
            {logs.length === 0 && <div className="muted">no study logs</div>}
            <hr />
            {sessions.map((x: any) => <div key={x.id} className="flex">{x.mentor_name} · {fmtIst(x.starts_at)} <StatusChip s={x.status} />
              {x.status === 'scheduled' && <button className="btn sm" onClick={() => doit(() => api(`/api/admin/sessions/${x.id}/complete`, { body: {} }), 'Marked completed')}>mark completed</button>}</div>)}
            {s.stage === 'active' && <div className="flex" style={{ marginTop: 8 }}>
              <input style={{ width: 140 }} value={mentor} onChange={(e) => setMentor(e.target.value)} />
              <input style={{ width: 90 }} type="number" value={inMin} onChange={(e) => setInMin(Number(e.target.value))} /> <span className="muted small">min from now</span>
              <button className="btn sm" onClick={() => doit(() => api(`/api/admin/students/${id}/sessions`, { body: { mentor_name: mentor, in_minutes: inMin } }), 'Session scheduled')}>schedule session</button>
            </div>}
          </Card>
        </div>
      </div>

      <Card title={`Notification history (${notifications.length})`}>
        <NotifTable rows={[...notifications].reverse().map((n: any) => ({ ...n, student_name: s.name }))} showStudent={false} />
      </Card>
    </>
  );
}
