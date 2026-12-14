import { useRef, useState } from 'react';
import { api } from './api';
import { Err, useAction } from './ui';

/** What an ops person needs to know about an enrol outcome, in plain words (no JSON). */
export function EnrolOutcome({ r, label, open }: { r: { duplicate: boolean; reason?: string; studentId?: string }; label?: string; open: (id: string) => void }) {
  const link = r.studentId ? <a onClick={() => open(r.studentId!)}> Open student →</a> : null;
  if (!r.duplicate) {
    return <div className="okmsg">{label && <b>{label}: </b>}<b>New student created.</b> Parent link and CRO notice are queued.{link}</div>;
  }
  return (
    <div className="callout small" style={{ background: '#fef9c3', borderColor: '#fde047' }}>
      {label && <b>{label}: </b>}<b>Duplicate ignored. Nothing was created or sent.</b>{' '}
      {r.reason === 'same_request'
        ? 'This exact request was already processed (same webhook/request id), so the repeat was absorbed.'
        : 'A different request, but this parent phone + student name already exists, so no second onboarding was started.'}
      {link}
    </div>
  );
}

const EMPTY = { student_name: '', student_phone: '', parent_name: '', parent_phone: '', parent_email: '' };
const newReqId = () => 'trial-' + Math.random().toString(36).slice(2, 10);

/** The admin's real "grant a trial" action. The request id is fixed for one form fill, so a double-click is a no-op. */
export function GrantTrial({ open, onGranted }: { open: (id: string) => void; onGranted: () => void }) {
  const [shown, setShown] = useState(false);
  const [f, setF] = useState(EMPTY);
  const [reqId, setReqId] = useState(newReqId);
  const [result, setResult] = useState<{ duplicate: boolean; reason?: string; studentId?: string } | null>(null);
  const act = useAction();
  const inFlight = useRef(false); // a second click before React re-renders must not send a second request
  const set = (k: keyof typeof EMPTY, v: string) => { setF((o) => ({ ...o, [k]: v })); };
  const ready = f.student_name.trim() && f.parent_name.trim() && f.parent_phone.trim();

  const submit = () => { if (inFlight.current) return; inFlight.current = true; void act.run(async () => {
    const body = { ...f, student_phone: f.student_phone || undefined, parent_email: f.parent_email || undefined, request_id: reqId };
    const r = await api('/api/admin/trials', { body });
    setResult(r);
    if (!r.duplicate) { setF(EMPTY); setReqId(newReqId()); } // done: next fill is a new request. Duplicates keep the id.
    onGranted();
  }, 'Trial processed').finally(() => { inFlight.current = false; }); };

  if (!shown) return <div style={{ margin: '0 0 12px' }}><button className="btn primary" onClick={() => setShown(true)}>+ Grant trial</button></div>;
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="flex" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <h3 style={{ margin: 0 }}>Grant a trial</h3>
        <a onClick={() => { setShown(false); setResult(null); }}>close</a>
      </div>
      <div className="muted small">Enters the same pipeline as a paid student: parent gets the onboarding link, the CRO is told, reminders start.</div>
      <div className="row" style={{ marginTop: 8 }}>
        <div><label>Student name *</label><input value={f.student_name} onChange={(e) => set('student_name', e.target.value)} /></div>
        <div><label>Student phone (optional)</label><input value={f.student_phone} onChange={(e) => set('student_phone', e.target.value)} placeholder="9810…" /></div>
        <div><label>Parent name *</label><input value={f.parent_name} onChange={(e) => set('parent_name', e.target.value)} /></div>
        <div><label>Parent phone *</label><input value={f.parent_phone} onChange={(e) => set('parent_phone', e.target.value)} placeholder="9810…" /></div>
        <div><label>Parent email</label><input value={f.parent_email} onChange={(e) => set('parent_email', e.target.value)} /></div>
      </div>
      <Err e={act.error} />
      {result && <EnrolOutcome r={result} open={open} />}
      <button className="btn primary" disabled={act.busy || !ready} onClick={submit}>{act.busy ? 'Granting…' : 'Grant trial'}</button>
    </div>
  );
}
