import { useEffect, useState } from 'react';
import { api, fmtIst } from './api';
import { Err, StatusChip } from './ui';

export function ParentForm({ token }: { token: string }) {
  const [ctx, setCtx] = useState<any>(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const [f, setF] = useState<any>({ relationship: 'mother', student_phone: '', student_email: '', preferred_language: 'english', consent: false, notes: '' });
  useEffect(() => { api(`/api/public/form/${token}`).then(setCtx).catch((e) => setErr(e.message)); }, [token]);
  const msg: Record<string, string> = { expired: 'This link has expired. Please ask your Alcovia relationship officer for a new one.', invalid: 'This link is not valid.', revoked: 'This link is no longer valid.' };
  if (err) return <div className="public"><div className="card"><h2>Alcovia</h2><p>{msg[err] ?? err}</p></div></div>;
  if (!ctx) return <div className="public">Loading…</div>;
  if (done || ctx.alreadySubmitted) {
    const a = ctx.appLink;
    const when = a?.state === 'sent' ? 'We have sent the app download link to your phone and email.'
      : a?.state === 'later' ? `We will send the app download link to your phone and email on ${fmtIst(a.at)} (we only message during the day).`
      : 'We are sending the app download link to your phone and email now.';
    return <div className="public"><div className="card"><h2>Thank you, {ctx.parentName}!</h2><p>The form for <b>{ctx.studentName}</b> is complete. {when}</p></div></div>;
  }
  return (
    <div className="public"><div className="card">
      <h2 style={{ marginTop: 0 }}>Alcovia onboarding</h2>
      <p className="muted">Hi {ctx.parentName}, please confirm a few details for <b>{ctx.studentName}</b>.</p>
      <label>You are the student's</label>
      <select value={f.relationship} onChange={(e) => setF({ ...f, relationship: e.target.value })}><option>mother</option><option>father</option><option>guardian</option></select>
      <label>Student's phone number (optional — we will send them the app link)</label>
      <input value={f.student_phone} onChange={(e) => setF({ ...f, student_phone: e.target.value })} placeholder="98xxxxxxxx" />
      <label>Student's email (optional)</label>
      <input value={f.student_email} onChange={(e) => setF({ ...f, student_email: e.target.value })} />
      <label>Preferred language for updates</label>
      <select value={f.preferred_language} onChange={(e) => setF({ ...f, preferred_language: e.target.value })}><option>english</option><option>hindi</option></select>
      <label>Anything we should know? (optional)</label>
      <textarea rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} style={{ fontFamily: 'inherit' }} />
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} />I consent to Alcovia contacting me about my child's progress.</label>
      <Err e={err} />
      <button className="btn primary" style={{ marginTop: 12 }} disabled={!f.consent} onClick={() => api(`/api/public/form/${token}`, { body: { ...f, student_phone: f.student_phone || undefined, student_email: f.student_email || undefined, notes: f.notes || undefined } }).then(() => api(`/api/public/form/${token}`)).then((c) => { setCtx(c); setDone(true); }).catch((e) => setErr(e.message))}>Submit</button>
    </div></div>
  );
}

export function ApkPage({ token }: { token: string }) {
  const [ctx, setCtx] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api(`/api/public/apk/${token}`).then(setCtx).catch((e) => setErr(e.message)); }, [token]);
  if (err) return <div className="public"><div className="card"><h2>Alcovia</h2><p>This download link is {err === 'expired' ? 'expired' : 'not valid'}. Please contact your relationship officer.</p></div></div>;
  if (!ctx) return <div className="public">Loading…</div>;
  return (
    <div className="public"><div className="card">
      <h2 style={{ marginTop: 0 }}>Alcovia app for {ctx.studentName}</h2>
      <p className="muted">Step 1: download and install the app (mock APK — nothing is downloaded in this demo).</p>
      <button className="btn">Download Alcovia.apk</button>
      <p className="muted" style={{ marginTop: 18 }}>Step 2: open the app and log in. <br /><span className="small">(In production the app logs in with a phone OTP. In this demo your personalised link is the credential, and the app's first call to our API is what marks the install as done.)</span></p>
      <button className="btn primary" onClick={() => { sessionStorage.setItem('apkToken', token); window.location.href = '/app'; }}>Open the app &amp; log in (simulated)</button>
    </div></div>
  );
}

export function StudentApp() {
  const [session, setSession] = useState(sessionStorage.getItem('session') ?? '');
  const [err, setErr] = useState('');
  const [state, setState] = useState<any>(null);
  const [val, setVal] = useState<any>(null);
  const [hours, setHours] = useState(2);
  const [note, setNote] = useState('');
  const [logMsg, setLogMsg] = useState('');
  const [tab, setTab] = useState<'home' | 'messages' | 'sessions'>('home');
  const [home, setHome] = useState<any>(null);
  const [seen, setSeen] = useState(0);
  const loadHome = () => session && api('/api/app/home', { session }).then(setHome).catch(() => {});
  useEffect(() => {
    if (!session || !state?.done) return;
    loadHome();
    const h = setInterval(loadHome, 4000);
    return () => clearInterval(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, state?.done]);
  const unread = Math.max(0, (home?.messages?.length ?? 0) - seen);

  const load = (s = session) => api('/api/app/onboarding', { session: s }).then((x) => { setState(x); setVal(null); }).catch((e) => { setErr(e.message); });
  useEffect(() => {
    if (session) { load(); return; }
    const t = sessionStorage.getItem('apkToken');
    if (!t) return;
    api('/api/app/login', { body: { token: t } }).then((r) => { sessionStorage.setItem('session', r.session); setSession(r.session); load(r.session); }).catch((e) => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const q = state?.question;
  const submit = () => api('/api/app/onboarding/answer', { session, body: { questionId: q.id, value: val } }).then((s) => { setState({ ...state, ...s }); setVal(null); setErr(''); }).catch((e) => setErr(e.message));
  return (
    <div className="phone">
      <h3 style={{ marginTop: 0 }}>Alcovia</h3>
      {!session && !err && <p className="muted">Open the app from the download link in your message to log in.</p>}
      <Err e={err} />
      {state && <p className="muted small">Hi {state.student.name}!</p>}
      {state?.content?.map((c: any) => <div className="callout" key={c.id}><b>{c.title}</b><div className="small">{c.body}</div></div>)}
      {q && (
        <>
          <h4>{q.text}</h4>
          {(q.type === 'single') && q.options.map((o: any) => <button key={o.value} className={'opt' + (val === o.value ? ' sel' : '')} onClick={() => setVal(o.value)}>{o.label}</button>)}
          {(q.type === 'multi') && q.options.map((o: any) => { const on = (val ?? []).includes(o.value); return <button key={o.value} className={'opt' + (on ? ' sel' : '')} onClick={() => setVal(on ? val.filter((x: string) => x !== o.value) : [...(val ?? []), o.value])}>{on ? '✓ ' : ''}{o.label}</button>; })}
          {q.type === 'number' && <input type="number" value={val ?? ''} onChange={(e) => setVal(e.target.value === '' ? null : Number(e.target.value))} />}
          {q.type === 'text' && <textarea rows={3} style={{ fontFamily: 'inherit' }} value={val ?? ''} onChange={(e) => setVal(e.target.value)} />}
          <button className="btn primary" style={{ marginTop: 12 }} disabled={val === null || val === '' || (Array.isArray(val) && !val.length)} onClick={submit}>Next</button>
        </>)}
      {state?.done && (
        <>
          <div className="flex" style={{ borderBottom: '1px solid var(--line)', marginBottom: 12, gap: 4 }}>
            {([['home', 'Home'], ['messages', 'Messages'], ['sessions', 'Sessions']] as const).map(([k, l]) => (
              <button key={k} className="btn sm" style={{ border: 0, borderBottom: tab === k ? '2px solid var(--brand)' : '2px solid transparent', borderRadius: 0 }}
                onClick={() => { setTab(k); if (k === 'messages') setSeen(home?.messages?.length ?? 0); }}>
                {l}{k === 'messages' && unread > 0 ? ` (${unread})` : ''}
              </button>))}
          </div>
          {tab === 'home' && (
            <>
              <h4 style={{ marginTop: 0 }}>You're all set 🎉</h4>
              {home?.today
                ? <div className="okmsg">Today's log is in: {home.today.hours}h{home.today.note ? ` — ${home.today.note}` : ''}</div>
                : <p className="muted small">You haven't logged today's study work yet. This is what the daily nudges watch.</p>}
              <label>Hours studied today</label><input type="number" value={hours} min={0} max={24} step={0.5} onChange={(e) => setHours(Number(e.target.value))} />
              <label>What did you work on?</label><input value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn primary" style={{ marginTop: 10 }} onClick={() => api('/api/app/log', { session, body: { hours, note } }).then((r) => { setLogMsg(`Logged for ${r.date}`); loadHome(); }).catch((e) => setErr(e.message))}>Submit today's log</button>
              {logMsg && <div className="okmsg">{logMsg}</div>}
              {state.content?.length > 0 && <div style={{ marginTop: 14 }}>{state.content.map((c: any) => <div className="callout" key={c.id}><b>{c.title}</b><div className="small">{c.body}</div></div>)}</div>}
            </>)}
          {tab === 'messages' && (
            <>
              <p className="muted small" style={{ marginTop: 0 }}>Messages Alcovia sent to you (this is what would arrive on your phone).</p>
              {(home?.messages ?? []).map((m: any) => (
                <div key={m.id} className="bubble" style={{ marginBottom: 8 }}>
                  <div className="muted small">{m.channel === 'whatsapp' ? 'WhatsApp' : m.channel === 'sms' ? 'SMS' : m.channel === 'app' ? 'In-app' : 'Email'} · {fmtIst(m.at)}</div>
                  {m.subject && <b>{m.subject}<br /></b>}{m.body}
                </div>))}
              {home && home.messages.length === 0 && <p className="muted">No messages yet.</p>}
            </>)}
          {tab === 'sessions' && (
            <>
              <p className="muted small" style={{ marginTop: 0 }}>Your 1:1 mentor sessions.</p>
              {(home?.sessions ?? []).map((x: any) => (
                <div key={x.id} className="flex" style={{ marginBottom: 6 }}><b>{x.mentor_name}</b><span className="muted small">{fmtIst(x.starts_at)}</span><StatusChip s={x.status} /></div>))}
              {home && home.sessions.length === 0 && <p className="muted">No sessions scheduled yet.</p>}
            </>)}
        </>)}
    </div>
  );
}
