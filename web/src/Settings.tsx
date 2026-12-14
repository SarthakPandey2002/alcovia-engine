import { useEffect, useState } from 'react';
import { api } from './api';
import { useLoad, Card, Err, useAction } from './ui';
import { QuestionBuilder } from './QuestionBuilder';

export function Settings() {
  const [sub, setSub] = useState<'config' | 'templates' | 'questions'>('config');
  return (
    <>
      <div className="flex" style={{ marginBottom: 12 }}>
        {(['config', 'templates', 'questions'] as const).map((s) => (
          <button key={s} className={'btn' + (sub === s ? ' primary' : '')} onClick={() => setSub(s)}>{s === 'config' ? 'Automation rules' : s === 'templates' ? 'Message templates' : 'Onboarding question tree'}</button>))}
      </div>
      {sub === 'config' && <ConfigEditor />}
      {sub === 'templates' && <TemplateEditor />}
      {sub === 'questions' && <QuestionBuilder />}
    </>
  );
}

function ConfigEditor() {
  const cfg = useLoad(() => api('/api/admin/config'));
  const [c, setC] = useState<any>(null);
  const act = useAction();
  useEffect(() => { if (cfg.data) setC(structuredClone(cfg.data)); }, [cfg.data]);
  if (!c) return <Err e={cfg.error || 'Loading…'} />;
  const set = (path: string[], v: any) => setC((old: any) => { const n = structuredClone(old); let o = n; path.slice(0, -1).forEach((k) => (o = o[k])); o[path.at(-1)!] = v; return n; });
  const num = (label: string, path: string[], hint?: string) => {
    const v = path.reduce((o, k) => o[k], c);
    return <div><label>{label}</label><input type="number" value={v} onChange={(e) => set(path, Number(e.target.value))} />{hint && <div className="muted small">{hint}</div>}</div>;
  };
  const chain = (role: string) => {
    const d = c.delivery[role];
    return <div><label>{role}: channel order (fallback)</label>
      <select value={d.chain.join('>')} onChange={(e) => set(['delivery', role, 'chain'], e.target.value ? e.target.value.split('>') : [])}>
        <option value="whatsapp>sms">WhatsApp, then SMS</option><option value="sms>whatsapp">SMS, then WhatsApp</option><option value="whatsapp">WhatsApp only</option><option value="sms">SMS only</option><option value="">no phone message</option>
      </select>
      <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={d.email} onChange={(e) => set(['delivery', role, 'email'], e.target.checked)} />also send email</label></div>;
  };
  return (
    <>
      <Err e={act.error} />{act.ok && <div className="okmsg">Saved, no deploy needed. New settings apply to everything scheduled from now on; a reminder that is already scheduled keeps its time, and the next one after it uses the new interval.</div>}
      <Card title="Reminders & escalation (Stages 3 and 4)">
        <div className="row">
          {num('Reminder interval (minutes)', ['reminder_interval_minutes'], '240 = every 4 hours')}
          {num('Max reminders before escalating', ['max_reminders'], 'then the CRO gets one escalation and automation for that step stops')}
          {num('Escalation wait (minutes)', ['escalation_wait_minutes'], 'grace after the last reminder')}
          {num('Link validity (hours)', ['link_ttl_hours'])}
          {num('Mark "stuck" after (hours)', ['stuck_threshold_hours'])}
        </div>
      </Card>
      <Card title="Quiet hours (IST) — messages go out only inside this window">
        <div className="row">
          <div><label>Window opens</label><input type="time" value={c.window_start} onChange={(e) => set(['window_start'], e.target.value)} /></div>
          <div><label>Window closes</label><input type="time" value={c.window_end} onChange={(e) => set(['window_end'], e.target.value)} /></div>
        </div>
      </Card>
      <Card title="Channels & retries">
        <div className="row">{chain('parent')}{chain('student')}{chain('cro')}</div>
        <div className="row">{num('Max send attempts per channel', ['retry', 'max_attempts'])}
          <div><label>Retry backoff (minutes, comma separated)</label><input value={c.retry.backoff_minutes.join(',')} onChange={(e) => set(['retry', 'backoff_minutes'], e.target.value.split(',').map((x: string) => Number(x.trim())).filter((x: number) => !isNaN(x)))} /></div></div>
      </Card>
      <Card title="Ongoing monitoring (Stage 6)">
        <div className="row">
          <div><label>Daily study-log check at (IST)</label><input type="time" value={c.nudges.daily_log_time} onChange={(e) => set(['nudges', 'daily_log_time'], e.target.value)} /></div>
          {num('Parent nudge delay (min)', ['nudges', 'parent_nudge_delay_minutes'])}
          {num('Days of inactivity before CRO escalation', ['nudges', 'inactivity_days'])}
          {num('Missed-session grace (min)', ['nudges', 'session_grace_minutes'])}
          {num('Remind before a session (min, 0 = off)', ['nudges', 'session_reminder_minutes'])}
        </div>
      </Card>
      <Card title="Demo: simulate a provider outage">
        <div className="flex">{(['whatsapp', 'sms', 'email'] as const).map((ch) => (
          <label key={ch} style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 400, margin: 0 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={c.mock.down_channels.includes(ch)}
              onChange={(e) => set(['mock', 'down_channels'], e.target.checked ? [...c.mock.down_channels, ch] : c.mock.down_channels.filter((x: string) => x !== ch))} />{ch} is down</label>))}</div>
      </Card>
      <button className="btn primary" disabled={act.busy} onClick={() => act.run(async () => { await api('/api/admin/config', { method: 'PUT', body: c }); cfg.reload(); })}>Save</button>
    </>
  );
}

function TemplateEditor() {
  const t = useLoad(() => api('/api/admin/templates'));
  const [key, setKey] = useState('');
  const [form, setForm] = useState<any>(null);
  const act = useAction();
  useEffect(() => {
    if (!t.data) return;
    const k = key || t.data.templates[0]?.key;
    if (k !== key) setKey(k);
    const row = t.data.templates.find((x: any) => x.key === k);
    if (row) setForm({ text: row.text, email_subject: row.email_subject, email_body: row.email_body, description: row.description });
  }, [t.data, key]);
  if (!t.data || !form) return <Err e={t.error || 'Loading…'} />;
  return (
    <Card title="Message templates">
      <div className="row"><div style={{ flex: '0 0 280px' }}><label>Template</label>
        <select size={14} style={{ height: 'auto' }} value={key} onChange={(e) => setKey(e.target.value)}>{t.data.templates.map((x: any) => <option key={x.key} value={x.key}>{x.key}</option>)}</select></div>
        <div style={{ flex: '3 1 400px' }}>
          <div className="muted small">{form.description}</div>
          <div className="muted small">Variables: {t.data.vars.map((v: string) => `{{${v}}}`).join('  ')}</div>
          <label>SMS / WhatsApp text</label><textarea rows={3} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />
          <label>Email subject</label><input value={form.email_subject} onChange={(e) => setForm({ ...form, email_subject: e.target.value })} />
          <label>Email body</label><textarea rows={6} value={form.email_body} onChange={(e) => setForm({ ...form, email_body: e.target.value })} />
          <Err e={act.error} />{act.ok && <div className="okmsg">Saved</div>}
          <button className="btn primary" style={{ marginTop: 10 }} onClick={() => act.run(async () => { await api(`/api/admin/templates/${key}`, { method: 'PUT', body: { text: form.text, email_subject: form.email_subject, email_body: form.email_body } }); t.reload(); })}>Save template</button>
        </div></div>
    </Card>
  );
}
