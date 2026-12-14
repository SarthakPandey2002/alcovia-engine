import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { useLoad, Card, Err, Chip, useAction } from './ui';

/**
 * Visual editor for the onboarding question tree. It only ever offers VALID choices
 * (a condition can only look at EARLIER questions, a jump can only go FORWARD), and the server
 * re-validates everything on save, so a non-engineer cannot publish a tree that contradicts itself.
 */

type Opt = { value: string; label: string };
type Q = { id: string; text: string; type: 'single' | 'multi' | 'text' | 'number'; options?: Opt[]; show_if?: any; rules?: { when: any; goto: string }[] };
type Block = { id: string; title: string; body: string; after: string; show_if?: any };
type Tree = { questions: Q[]; content: Block[] };
type Row = { q: string; op: string; value?: any };

const OPS: [string, string][] = [
  ['eq', 'is'], ['neq', 'is not'], ['in', 'is any of'], ['not_in', 'is none of'],
  ['contains', 'includes'], ['answered', 'has been answered'], ['not_answered', 'has not been answered'],
];
const TYPES: Record<string, string> = { single: 'Pick one', multi: 'Pick several', number: 'Number', text: 'Free text' };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
const uniq = (base: string, taken: string[]) => { let id = base || 'item', n = 2; while (taken.includes(id)) id = `${base}_${n++}`; return id; };

// ---- condition <-> rows (the builder handles flat AND / flat OR; anything fancier is kept untouched) ----
const isSimple = (c: any) => c && typeof c === 'object' && 'q' in c;
function parseCond(c: any): { mode: 'all' | 'any'; rows: Row[] } | 'complex' {
  if (!c) return { mode: 'all', rows: [] };
  if (isSimple(c)) return { mode: 'all', rows: [c] };
  if (Array.isArray(c.all) && c.all.every(isSimple)) return { mode: 'all', rows: c.all };
  if (Array.isArray(c.any) && c.any.every(isSimple)) return { mode: 'any', rows: c.any };
  return 'complex';
}
function buildCond(mode: 'all' | 'any', rows: Row[]) {
  const clean = rows.map((r) => (r.op === 'answered' || r.op === 'not_answered' ? { q: r.q, op: r.op } : r));
  if (clean.length === 0) return undefined;
  if (clean.length === 1) return clean[0];
  return { [mode]: clean };
}

function CondEditor({ value, onChange, choices, all, empty }: { value: any; onChange: (c: any) => void; choices: Q[]; all: Q[]; empty: string }) {
  const parsed = parseCond(value);
  if (parsed === 'complex')
    return <div className="callout small">This rule uses an advanced condition. Edit it in <b>Advanced (JSON)</b> below, or <a onClick={() => onChange(undefined)}>clear it</a>.</div>;
  const { mode, rows } = parsed;
  const set = (r: Row[], m = mode) => onChange(buildCond(m, r));
  const defaultRow = (): Row => ({ q: choices[0]?.id ?? '', op: 'eq', value: choices[0]?.options?.[0]?.value ?? '' });
  return (
    <div>
      {rows.length === 0 && <div className="muted small">{empty}</div>}
      {rows.map((r, i) => {
        const src = all.find((x) => x.id === r.q);
        const multiVal = r.op === 'in' || r.op === 'not_in';
        const noVal = r.op === 'answered' || r.op === 'not_answered';
        return (
          <div className="flex" key={i} style={{ marginBottom: 6 }}>
            <span className="muted small" style={{ width: 34 }}>{i === 0 ? 'if' : mode === 'all' ? 'and' : 'or'}</span>
            <select style={{ width: 240 }} value={r.q} onChange={(e) => { const nq = all.find((x) => x.id === e.target.value); set(rows.map((x, j) => (j === i ? { q: e.target.value, op: 'eq', value: nq?.options?.[0]?.value ?? '' } : x))); }}>
              {!choices.find((c) => c.id === r.q) && <option value={r.q}>{r.q} (invalid here)</option>}
              {choices.map((c) => <option key={c.id} value={c.id}>{c.text.slice(0, 50) || c.id}</option>)}
            </select>
            <select style={{ width: 170 }} value={r.op} onChange={(e) => set(rows.map((x, j) => (j === i ? { q: x.q, op: e.target.value, value: e.target.value === 'in' || e.target.value === 'not_in' ? [] : src?.options?.[0]?.value ?? '' } : x)))}>
              {OPS.filter(([op]) => (op !== 'contains' || src?.type === 'multi') && (!['in', 'not_in', 'eq', 'neq'].includes(op) || src?.type !== 'multi' || op === 'eq' || op === 'neq')).map(([op, l]) => <option key={op} value={op}>{l}</option>)}
            </select>
            {!noVal && !multiVal && (src?.options?.length
              ? <select style={{ width: 200 }} value={r.value ?? ''} onChange={(e) => set(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}>{src.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
              : <input style={{ width: 200 }} value={r.value ?? ''} onChange={(e) => set(rows.map((x, j) => (j === i ? { ...x, value: src?.type === 'number' ? Number(e.target.value) : e.target.value } : x)))} />)}
            {multiVal && <div className="flex">{(src?.options ?? []).map((o) => {
              const on = (r.value ?? []).includes(o.value);
              return <label key={o.value} style={{ display: 'flex', gap: 4, alignItems: 'center', margin: 0, fontWeight: 400 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={on} onChange={() => set(rows.map((x, j) => (j === i ? { ...x, value: on ? x.value.filter((v: string) => v !== o.value) : [...(x.value ?? []), o.value] } : x)))} />{o.label}</label>;
            })}</div>}
            <button className="btn sm danger" onClick={() => set(rows.filter((_, j) => j !== i))}>remove</button>
          </div>
        );
      })}
      <div className="flex">
        <button className="btn sm" disabled={!choices.length} onClick={() => set([...rows, defaultRow()])}>+ add condition</button>
        {rows.length > 1 && <select style={{ width: 230 }} value={mode} onChange={(e) => set(rows, e.target.value as 'all' | 'any')}><option value="all">all of these must be true</option><option value="any">any one of these is enough</option></select>}
      </div>
    </div>
  );
}

export function QuestionBuilder() {
  const server = useLoad(() => api('/api/admin/question-tree'));
  const [tree, setTree] = useState<Tree | null>(null);
  const [orig, setOrig] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [newText, setNewText] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [json, setJson] = useState<string | null>(null);
  const act = useAction();

  useEffect(() => { if (server.data) { setTree(server.data.tree); setOrig(JSON.stringify(server.data.tree)); setJson(null); } }, [server.data]);
  const dirty = tree ? JSON.stringify(tree) !== orig : false;

  // live validation (debounced)
  const t = useRef<any>(null);
  useEffect(() => {
    if (!tree) return;
    clearTimeout(t.current);
    t.current = setTimeout(() => api('/api/admin/question-tree/validate', { body: tree }).then((r) => setProblems(r.problems)).catch(() => {}), 350);
    return () => clearTimeout(t.current);
  }, [tree]);

  if (!tree) return <Err e={server.error || 'Loading…'} />;
  const qs = tree.questions;
  const patchQ = (i: number, p: Partial<Q>) => setTree({ ...tree, questions: qs.map((q, j) => (j === i ? { ...q, ...p } : q)) });
  const move = (i: number, d: number) => { const a = [...qs]; const [x] = a.splice(i, 1); a.splice(i + d, 0, x); setTree({ ...tree, questions: a }); };
  const referenced = (id: string) => JSON.stringify({ ...tree, questions: qs.filter((q) => q.id !== id) }).match(new RegExp(`"(q|goto|after)":"${id}"`));

  const add = () => {
    const text = newText.trim(); if (!text) return;
    const id = uniq(slug(text), qs.map((q) => q.id));
    setTree({ ...tree, questions: [...qs, { id, text, type: 'single', options: [{ value: 'opt_1', label: 'Option 1' }, { value: 'opt_2', label: 'Option 2' }] }] });
    setNewText(''); setOpen(id);
  };
  const remove = (i: number) => {
    const q = qs[i];
    if (referenced(q.id)) return act.run(async () => { throw new Error(`"${q.text}" is used by another question's rule or by a content block. Remove those first.`); });
    if (window.confirm(`Delete "${q.text}"?`)) setTree({ ...tree, questions: qs.filter((_, j) => j !== i) });
  };
  const setOpt = (i: number, k: number, p: Partial<Opt>) => {
    const q = qs[i]; const opts = [...(q.options ?? [])];
    const cur = opts[k];
    const next = { ...cur, ...p };
    if (p.label !== undefined && /^opt_\d+$/.test(cur.value)) next.value = uniq(slug(p.label) || cur.value, opts.filter((_, j) => j !== k).map((o) => o.value));
    opts[k] = next; patchQ(i, { options: opts });
  };

  return (
    <>
      <div className="callout small">
        Build the onboarding as an ordered list. Each question can be <b>asked only when earlier answers match</b>, and an answer can <b>skip ahead</b>. Blocks of content are shown after a question is answered.
        The editor only offers valid choices and the server re-checks on save, so the student can never be shown something that contradicts an earlier answer. Students already onboarding keep their version; new logins get the latest.
      </div>
      <Err e={act.error} />{act.ok && <div className="okmsg">Saved as a new version. New student logins will use it.</div>}
      {problems.length > 0 && <div className="err"><b>Fix before saving:</b>{problems.map((p, i) => <div key={i}>• {p}</div>)}</div>}

      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: '3 1 560px' }}>
          <div className="flex" style={{ marginBottom: 10 }}>
            <b>Version {server.data?.version}</b>{dirty ? <Chip tone="warn">unsaved changes</Chip> : <Chip tone="ok">saved</Chip>}
            <span style={{ flex: 1 }} />
            <button className="btn" disabled={!dirty} onClick={() => setTree(JSON.parse(orig))}>Discard changes</button>
            <button className="btn primary" disabled={!dirty || problems.length > 0 || act.busy} onClick={() => act.run(async () => { await api('/api/admin/question-tree', { method: 'PUT', body: tree }); await server.reload(); })}>Save new version</button>
          </div>

          {qs.map((q, i) => {
            const earlier = qs.slice(0, i);
            const later = qs.slice(i + 1);
            const isOpen = open === q.id;
            const cond = parseCond(q.show_if);
            return (
              <div className="card" key={q.id} style={{ padding: 12 }}>
                <div className="flex">
                  <b style={{ width: 22 }}>{i + 1}.</b>
                  <a style={{ flex: 1, color: 'inherit' }} onClick={() => setOpen(isOpen ? null : q.id)}>{q.text || <i>(no text)</i>}</a>
                  <Chip tone="gray">{TYPES[q.type]}</Chip>
                  {cond !== 'complex' && cond.rows.length > 0 && <Chip tone="info">conditional</Chip>}
                  {(q.rules?.length ?? 0) > 0 && <Chip tone="info">{q.rules!.length} jump rule{q.rules!.length > 1 ? 's' : ''}</Chip>}
                  <button className="btn sm" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button className="btn sm" disabled={i === qs.length - 1} onClick={() => move(i, 1)}>↓</button>
                  <button className="btn sm" onClick={() => setOpen(isOpen ? null : q.id)}>{isOpen ? 'close' : 'edit'}</button>
                </div>
                {isOpen && (
                  <div style={{ marginTop: 10 }}>
                    <label>Question shown to the student</label>
                    <input value={q.text} onChange={(e) => patchQ(i, { text: e.target.value })} />
                    <div className="row">
                      <div><label>Answer type</label>
                        <select value={q.type} onChange={(e) => { const type = e.target.value as Q['type']; patchQ(i, { type, options: type === 'single' || type === 'multi' ? q.options?.length ? q.options : [{ value: 'opt_1', label: 'Option 1' }, { value: 'opt_2', label: 'Option 2' }] : undefined }); }}>
                          {Object.entries(TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                      <div><label>Internal id (fixed)</label><input value={q.id} disabled /></div>
                    </div>
                    {(q.type === 'single' || q.type === 'multi') && (
                      <>
                        <label>Answer choices</label>
                        {(q.options ?? []).map((o, k) => (
                          <div className="flex" key={k} style={{ marginBottom: 4 }}>
                            <input style={{ flex: 2 }} value={o.label} onChange={(e) => setOpt(i, k, { label: e.target.value })} />
                            <input style={{ flex: 1 }} className="mono" title="value used in rules" value={o.value} disabled />
                            <button className="btn sm danger" disabled={(q.options?.length ?? 0) <= 2} onClick={() => patchQ(i, { options: q.options!.filter((_, j) => j !== k) })}>remove</button>
                          </div>))}
                        <button className="btn sm" onClick={() => patchQ(i, { options: [...(q.options ?? []), { value: uniq(`opt_${(q.options?.length ?? 0) + 1}`, (q.options ?? []).map((o) => o.value)), label: `Option ${(q.options?.length ?? 0) + 1}` }] })}>+ add choice</button>
                      </>)}
                    <label style={{ marginTop: 14 }}>Only ask this question when…</label>
                    <CondEditor value={q.show_if} onChange={(c) => patchQ(i, { show_if: c })} choices={earlier} all={qs} empty={i === 0 ? 'The first question is always asked.' : 'Always asked (no condition).'} />
                    <label style={{ marginTop: 14 }}>After answering, skip ahead…</label>
                    {(q.rules ?? []).map((r, k) => (
                      <div key={k} className="card" style={{ background: '#fafafa', padding: 10, marginBottom: 8 }}>
                        <CondEditor value={r.when} onChange={(c) => patchQ(i, { rules: q.rules!.map((x, j) => (j === k ? { ...x, when: c ?? { q: q.id, op: 'answered' } } : x)) })} choices={[...earlier, q]} all={qs} empty="" />
                        <div className="flex" style={{ marginTop: 6 }}>
                          <span className="muted small">then go to</span>
                          <select style={{ width: 280 }} value={r.goto} onChange={(e) => patchQ(i, { rules: q.rules!.map((x, j) => (j === k ? { ...x, goto: e.target.value } : x)) })}>
                            <option value="END">the end of onboarding</option>
                            {later.map((l) => <option key={l.id} value={l.id}>{l.text.slice(0, 60)}</option>)}
                            {r.goto !== 'END' && !later.find((l) => l.id === r.goto) && <option value={r.goto}>{r.goto} (invalid: must be later)</option>}
                          </select>
                          <button className="btn sm danger" onClick={() => patchQ(i, { rules: q.rules!.filter((_, j) => j !== k) })}>remove rule</button>
                        </div>
                      </div>))}
                    <button className="btn sm" onClick={() => patchQ(i, { rules: [...(q.rules ?? []), { when: { q: q.id, op: q.type === 'single' && q.options?.length ? 'eq' : 'answered', ...(q.type === 'single' && q.options?.length ? { value: q.options[0].value } : {}) }, goto: 'END' }] })}>+ add skip-ahead rule</button>
                    <div style={{ marginTop: 12 }}><button className="btn sm danger" onClick={() => remove(i)}>Delete this question</button></div>
                  </div>)}
              </div>
            );
          })}

          <div className="flex" style={{ marginBottom: 20 }}>
            <input style={{ flex: 1 }} placeholder="Type a new question, e.g. What do you enjoy most?" value={newText} onChange={(e) => setNewText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
            <button className="btn primary" onClick={add} disabled={!newText.trim()}>+ Add question</button>
          </div>

          <Card title="Content blocks (tips and messages shown after an answer)">
            {tree.content.map((b, i) => {
              const ai = qs.findIndex((q) => q.id === b.after);
              const patchB = (p: Partial<Block>) => setTree({ ...tree, content: tree.content.map((x, j) => (j === i ? { ...x, ...p } : x)) });
              return (
                <div className="card" key={b.id} style={{ background: '#fafafa', padding: 10 }}>
                  <div className="row">
                    <div><label>Title</label><input value={b.title} onChange={(e) => patchB({ title: e.target.value })} /></div>
                    <div><label>Show after the student answers</label>
                      <select value={b.after} onChange={(e) => patchB({ after: e.target.value, show_if: undefined })}>{qs.map((q) => <option key={q.id} value={q.id}>{q.text.slice(0, 60)}</option>)}</select></div>
                  </div>
                  <label>Message</label><textarea rows={2} style={{ fontFamily: 'inherit' }} value={b.body} onChange={(e) => patchB({ body: e.target.value })} />
                  <label>Only show when…</label>
                  <CondEditor value={b.show_if} onChange={(c) => patchB({ show_if: c })} choices={qs.slice(0, ai + 1)} all={qs} empty="Always shown after that question." />
                  <div style={{ marginTop: 8 }}><button className="btn sm danger" onClick={() => setTree({ ...tree, content: tree.content.filter((_, j) => j !== i) })}>Delete block</button></div>
                </div>);
            })}
            <button className="btn sm" disabled={!qs.length} onClick={() => setTree({ ...tree, content: [...tree.content, { id: uniq('block', tree.content.map((c) => c.id)), title: 'New tip', body: '', after: qs[0].id }] })}>+ add content block</button>
          </Card>

          <Card title="Advanced (JSON)" right={<button className="btn sm" onClick={() => setJson(json === null ? JSON.stringify(tree, null, 2) : null)}>{json === null ? 'show' : 'hide'}</button>}>
            {json !== null && (
              <>
                <textarea rows={16} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} />
                <button className="btn sm" style={{ marginTop: 6 }} onClick={() => { try { setTree(JSON.parse(json)); setJson(null); } catch (e: any) { alert('Invalid JSON: ' + e.message); } }}>Apply JSON to the editor</button>
              </>)}
            {json === null && <span className="muted small">For power users: the complete tree as JSON, including nested conditions the visual editor cannot build.</span>}
          </Card>
        </div>

        <div style={{ flex: '1 1 320px', position: 'sticky', top: 70 }}>
          <Preview tree={tree} blocked={problems.length > 0} />
        </div>
      </div>
    </>
  );
}

/** Walks the (unsaved) tree exactly as a student would, using the real decision engine on the server. */
function Preview({ tree, blocked }: { tree: Tree; blocked: boolean }) {
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [state, setState] = useState<any>(null);
  const [err, setErr] = useState('');
  const [val, setVal] = useState<any>(null);
  const key = useMemo(() => JSON.stringify([tree, answers]), [tree, answers]);
  useEffect(() => {
    if (blocked) { setErr('Fix the problems above to preview.'); return; }
    const h = setTimeout(() => api('/api/admin/question-tree/preview', { body: { tree, answers } }).then((s) => { setState(s); setErr(''); }).catch((e) => setErr(e.message)), 250);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, blocked]);
  const q = state?.question;
  return (
    <div className="phone" style={{ minHeight: 420, margin: 0 }}>
      <div className="flex" style={{ justifyContent: 'space-between' }}><b>Try it as a student</b><button className="btn sm" onClick={() => { setAnswers({}); setVal(null); }}>restart</button></div>
      <div className="muted small">Uses your unsaved edits and the real decision engine.</div>
      <Err e={err} />
      {state?.content?.map((c: any) => <div className="callout" key={c.id}><b>{c.title}</b><div className="small">{c.body}</div></div>)}
      {q && !err && (
        <>
          <h4>{q.text}</h4>
          {q.type === 'single' && q.options.map((o: Opt) => <button key={o.value} className={'opt' + (val === o.value ? ' sel' : '')} onClick={() => setVal(o.value)}>{o.label}</button>)}
          {q.type === 'multi' && q.options.map((o: Opt) => { const on = (val ?? []).includes(o.value); return <button key={o.value} className={'opt' + (on ? ' sel' : '')} onClick={() => setVal(on ? val.filter((x: string) => x !== o.value) : [...(val ?? []), o.value])}>{on ? '✓ ' : ''}{o.label}</button>; })}
          {q.type === 'number' && <input type="number" value={val ?? ''} onChange={(e) => setVal(e.target.value === '' ? null : Number(e.target.value))} />}
          {q.type === 'text' && <textarea rows={3} style={{ fontFamily: 'inherit' }} value={val ?? ''} onChange={(e) => setVal(e.target.value)} />}
          <button className="btn primary" style={{ marginTop: 10 }} disabled={val === null || val === '' || (Array.isArray(val) && !val.length)} onClick={() => { setAnswers({ ...answers, [q.id]: val }); setVal(null); }}>Next</button>
        </>)}
      {state?.done && !err && <p><b>Onboarding complete 🎉</b></p>}
      <div className="muted small" style={{ marginTop: 14 }}>Answers so far: {Object.keys(answers).length ? JSON.stringify(answers) : 'none'}</div>
    </div>
  );
}
