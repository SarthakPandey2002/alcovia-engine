import { useState } from 'react';
import { api } from './api';
import { Card, Err, useAction } from './ui';
import { EnrolOutcome } from './GrantTrial';

const NAMES = ['Aarav', 'Diya', 'Kabir', 'Ira', 'Vihaan', 'Anaya', 'Reyansh', 'Myra'];

export function Simulators({ open }: { open: (id: string) => void }) {
  const [f, setF] = useState({ student_name: 'Aarav Sharma', student_phone: '', parent_name: 'Neha Sharma', parent_phone: '9810001001', parent_email: 'parent1@example.com' });
  const [dup, setDup] = useState(true);
  const pay = useAction();
  const [result, setResult] = useState<any>(null);
  const set = (k: string, v: string) => setF((o) => ({ ...o, [k]: v }));
  const fresh = () => set('student_name', NAMES[Math.floor(Math.random() * NAMES.length)] + ' ' + Math.random().toString(36).slice(2, 5).toUpperCase());

  const fields = (
    <div className="row">
      <div><label>Student name</label><input value={f.student_name} onChange={(e) => set('student_name', e.target.value)} /></div>
      <div><label>Student phone (optional)</label><input value={f.student_phone} onChange={(e) => set('student_phone', e.target.value)} placeholder="9810…" /></div>
      <div><label>Parent name</label><input value={f.parent_name} onChange={(e) => set('parent_name', e.target.value)} /></div>
      <div><label>Parent phone</label><input value={f.parent_phone} onChange={(e) => set('parent_phone', e.target.value)} /></div>
      <div><label>Parent email</label><input value={f.parent_email} onChange={(e) => set('parent_email', e.target.value)} /></div>
    </div>
  );

  return (
    <>
      <div className="callout small">Payments, SMS, WhatsApp and email are <b>mocked</b>. The payment button below builds a real Razorpay-shaped <code>payment.captured</code> payload, signs it with the webhook secret (HMAC-SHA256) and POSTs it through the same handler a real webhook would hit. Sent messages appear in the <b>Outbox</b> tab.</div>
      <Card title="1 · Payment succeeds (Razorpay webhook)">
        <div className="muted small" style={{ marginBottom: 6 }}>Mock failure triggers (type into the fields): parent phone ending <b>9999</b> = WhatsApp rejects → falls back to SMS · <b>5555</b> = flaky, retried with backoff · <b>0000</b> = invalid on every channel → Needs attention · parent email <b>@bounce.test</b> = bounces.</div>
        {fields}
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={dup} onChange={(e) => setDup(e.target.checked)} />Razorpay delivers the same webhook twice (retry) — must NOT start onboarding twice</label>
        <Err e={pay.error} />
        <button className="btn primary" disabled={pay.busy} onClick={() => pay.run(async () => { setResult(await api('/api/admin/simulate/payment', { body: { ...f, duplicate: dup } })); fresh(); }, 'Webhook sent')}>Simulate successful payment</button>
        {result?.first && <EnrolOutcome label="Webhook delivery 1" r={result.first} open={open} />}
        {result?.retry_delivery && <EnrolOutcome label="Retry delivery (same event id)" r={result.retry_delivery} open={open} />}
        {result?.first && <details><summary className="muted small">raw response</summary><pre className="bubble mono">{JSON.stringify(result, null, 2)}</pre></details>}
      </Card>
    </>
  );
}
