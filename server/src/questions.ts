/**
 * Stage 5 decision model: deterministic, rule-based, pure (no I/O).
 *
 *   nextQuestion(tree, answers) -> the next question | null (finished)
 *
 * Why rules and not an LLM here: the product requirement is a HARD invariant -
 * "never show a question that contradicts an earlier answer". A rules engine can
 * guarantee that by construction (see validateTree: conditions may only reference EARLIER
 * questions, jumps only go forward). An LLM can only make it "likely".
 */

export type Cond =
  | { q: string; op: 'eq' | 'neq' | 'in' | 'not_in' | 'contains' | 'answered' | 'not_answered'; value?: unknown }
  | { all: Cond[] }
  | { any: Cond[] }
  | { not: Cond };

export interface Option { value: string; label: string }
export interface Question {
  id: string;
  text: string;
  type: 'single' | 'multi' | 'text' | 'number';
  options?: Option[];
  show_if?: Cond;                                      // question is only ever asked when this holds
  rules?: { when: Cond; goto: string | 'END' }[];     // after answering: first matching rule jumps (forward only)
}
export interface ContentBlock {
  id: string;
  title: string;
  body: string;
  after: string;                                       // shown once this question has been answered
  show_if?: Cond;
}
export interface Tree { questions: Question[]; content: ContentBlock[] }
export type Answers = Record<string, unknown>;

export function evalCond(c: Cond | undefined, a: Answers): boolean {
  if (!c) return true;
  if ('all' in c) return c.all.every((x) => evalCond(x, a));
  if ('any' in c) return c.any.some((x) => evalCond(x, a));
  if ('not' in c) return !evalCond(c.not, a);
  const has = c.q in a;
  const v = a[c.q];
  switch (c.op) {
    case 'answered': return has;
    case 'not_answered': return !has;
    case 'eq': return has && v === c.value;
    case 'neq': return has && v !== c.value;
    case 'in': return has && Array.isArray(c.value) && c.value.includes(v as never);
    case 'not_in': return has && Array.isArray(c.value) && !c.value.includes(v as never);
    case 'contains': return has && Array.isArray(v) && v.includes(c.value as never);
  }
}

export function nextQuestion(tree: Tree, answers: Answers): Question | null {
  const qs = tree.questions;
  let i = 0;
  let guard = 0;
  while (i < qs.length && guard++ < 10_000) {
    const q = qs[i];
    if (!evalCond(q.show_if, answers)) { i++; continue; }
    if (!(q.id in answers)) return q;
    const jump = q.rules?.find((r) => evalCond(r.when, answers));
    if (!jump) { i++; continue; }
    if (jump.goto === 'END') return null;
    const target = qs.findIndex((x) => x.id === jump.goto);
    i = target > i ? target : i + 1;
  }
  return null;
}

/** Content the student may see right now. Only content tied to an answered question, and whose own condition holds. */
export function visibleContent(tree: Tree, answers: Answers): ContentBlock[] {
  return tree.content.filter((c) => c.after in answers && evalCond(c.show_if, answers));
}

// ---------- explaining decisions (read-only views of what the engine did) ----------

/** The option label for a stored answer ("jee" -> "JEE"); free text and numbers are shown as they are. */
export function answerLabel(q: Question, v: unknown): string {
  const lab = (x: unknown) => q.options?.find((o) => o.value === x)?.label ?? String(x);
  return Array.isArray(v) ? v.map(lab).join(', ') : lab(v);
}

function describeCond(c: Cond, tree: Tree): string {
  if ('all' in c) return c.all.map((x) => describeCond(x, tree)).join(' and ');
  if ('any' in c) return c.any.map((x) => describeCond(x, tree)).join(' or ');
  if ('not' in c) return `not (${describeCond(c.not, tree)})`;
  const q = tree.questions.find((x) => x.id === c.q);
  const name = `"${q?.text ?? c.q}"`;
  const lab = (v: unknown) => (q ? answerLabel(q, v) : String(v));
  switch (c.op) {
    case 'eq': return `${name} is ${lab(c.value)}`;
    case 'neq': return `${name} is not ${lab(c.value)}`;
    case 'in': return `${name} is one of ${(c.value as unknown[]).map(lab).join(', ')}`;
    case 'not_in': return `${name} is none of ${(c.value as unknown[]).map(lab).join(', ')}`;
    case 'contains': return `${name} includes ${lab(c.value)}`;
    case 'answered': return `${name} was answered`;
    case 'not_answered': return `${name} was not answered`;
  }
}

export interface JourneyItem {
  id: string; text: string;
  status: 'answered' | 'skipped' | 'next' | 'later';
  answer?: string;      // answered: the label of what they said
  reason?: string;      // skipped: why the engine never asked it
}

/**
 * For the admin: walk the tree exactly like nextQuestion does, but record what happened to EVERY question
 * (answered / skipped and why / still to come). Pure and read-only: the decision itself stays in nextQuestion.
 */
export function explainJourney(tree: Tree, answers: Answers): JourneyItem[] {
  const qs = tree.questions;
  const out: JourneyItem[] = qs.map((q) => ({ id: q.id, text: q.text, status: 'later' as const }));
  const skipIf = (i: number): boolean => {
    const q = qs[i];
    if (evalCond(q.show_if, answers)) return false;
    out[i] = { ...out[i], status: 'skipped', reason: `Only asked when ${describeCond(q.show_if!, tree)}, which did not apply to this student` };
    return true;
  };
  let i = 0;
  while (i < qs.length) {
    const q = qs[i];
    if (skipIf(i)) { i++; continue; }
    if (!(q.id in answers)) {
      out[i].status = 'next';
      for (let j = i + 1; j < qs.length; j++) skipIf(j);   // questions after it that can already be ruled out
      break;
    }
    out[i] = { ...out[i], status: 'answered', answer: answerLabel(q, answers[q.id]) };
    const jump = q.rules?.find((r) => evalCond(r.when, answers));
    if (!jump) { i++; continue; }
    const why = `A rule skipped it after "${q.text}" was answered ${out[i].answer}`;
    if (jump.goto === 'END') { for (let j = i + 1; j < qs.length; j++) out[j] = { ...out[j], status: 'skipped', reason: why + ' (it ends the questions)' }; break; }
    const target = qs.findIndex((x) => x.id === jump.goto);
    if (target > i) { for (let j = i + 1; j < target; j++) out[j] = { ...out[j], status: 'skipped', reason: why }; i = target; } else i++;
  }
  return out;
}

/** Plain-text recap of what the student told us (only questions they actually answered), for the CRO. */
export function summarizeAnswers(tree: Tree, answers: Answers): string {
  return explainJourney(tree, answers).filter((x) => x.status === 'answered').map((x) => `- ${x.text} ${x.answer}`).join('\n');
}

export function validateAnswer(q: Question, value: unknown): string | null {
  const optVals = (q.options ?? []).map((o) => o.value);
  switch (q.type) {
    case 'single': return typeof value === 'string' && optVals.includes(value) ? null : 'choose one of the listed options';
    case 'multi':
      return Array.isArray(value) && value.length > 0 && value.every((v) => optVals.includes(v)) && new Set(value).size === value.length
        ? null : 'choose one or more of the listed options';
    case 'number': return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000 ? null : 'enter a number between 0 and 1000';
    case 'text': return typeof value === 'string' && value.trim().length >= 1 && value.length <= 500 ? null : 'enter 1-500 characters';
  }
}

/** Static checks that make the "no contradiction" guarantee true for ANY tree an admin saves. Returns error list. */
export function validateTree(tree: unknown): string[] {
  const errs: string[] = [];
  const t = tree as Tree;
  if (!t || !Array.isArray(t.questions) || t.questions.length === 0) return ['tree.questions must be a non-empty array'];
  if (!Array.isArray(t.content)) return ['tree.content must be an array (can be empty)'];
  const idx = new Map<string, number>();
  t.questions.forEach((q, i) => {
    if (!q.id || typeof q.id !== 'string') errs.push(`question #${i + 1} has no id`);
    else if (idx.has(q.id)) errs.push(`duplicate question id "${q.id}"`);
    else idx.set(q.id, i);
    if (!q.text) errs.push(`question "${q.id}" has no text`);
    if (!['single', 'multi', 'text', 'number'].includes(q.type)) errs.push(`question "${q.id}" has invalid type`);
    if (q.type === 'single' || q.type === 'multi') {
      const vals = (q.options ?? []).map((o) => o.value);
      if (vals.length < 2) errs.push(`question "${q.id}" needs at least 2 options`);
      if (new Set(vals).size !== vals.length) errs.push(`question "${q.id}" has duplicate option values`);
    }
  });
  const refs = (c: Cond | undefined, out: string[] = []): string[] => {
    if (!c) return out;
    if ('all' in c) c.all.forEach((x) => refs(x, out));
    else if ('any' in c) c.any.forEach((x) => refs(x, out));
    else if ('not' in c) refs(c.not, out);
    else out.push(c.q);
    return out;
  };
  t.questions.forEach((q, i) => {
    for (const r of refs(q.show_if)) {
      const j = idx.get(r);
      if (j === undefined) errs.push(`"${q.id}".show_if references unknown question "${r}"`);
      else if (j >= i) errs.push(`"${q.id}".show_if may only depend on EARLIER questions ("${r}" comes later or is itself)`);
    }
    q.rules?.forEach((rule, k) => {
      for (const r of refs(rule.when)) {
        const j = idx.get(r);
        if (j === undefined) errs.push(`"${q.id}".rules[${k}] references unknown question "${r}"`);
        else if (j > i) errs.push(`"${q.id}".rules[${k}] may not look at later question "${r}"`);
      }
      if (rule.goto !== 'END') {
        const j = idx.get(rule.goto);
        if (j === undefined) errs.push(`"${q.id}".rules[${k}] jumps to unknown question "${rule.goto}"`);
        else if (j <= i) errs.push(`"${q.id}".rules[${k}] must jump FORWARD (no loops)`);
      }
    });
  });
  const cid = new Set<string>();
  t.content.forEach((c) => {
    if (cid.has(c.id)) errs.push(`duplicate content id "${c.id}"`);
    cid.add(c.id);
    const ai = idx.get(c.after);
    if (ai === undefined) { errs.push(`content "${c.id}" is attached to unknown question "${c.after}"`); return; }
    for (const r of refs(c.show_if)) {
      const j = idx.get(r);
      if (j === undefined) errs.push(`content "${c.id}" references unknown question "${r}"`);
      else if (j > ai) errs.push(`content "${c.id}" may only depend on questions up to "${c.after}"`);
    }
  });
  return errs;
}

export const DEFAULT_TREE: Tree = {
  questions: [
    { id: 'grade', text: 'Which class are you in?', type: 'single',
      options: ['8', '9', '10', '11', '12'].map((v) => ({ value: v, label: `Class ${v}` })) },
    { id: 'exam_prep', text: 'Are you preparing for a competitive exam (JEE, NEET, Olympiads, etc.)?', type: 'single',
      options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] },
    { id: 'exam_which', text: 'Which exam are you preparing for?', type: 'single',
      show_if: { q: 'exam_prep', op: 'eq', value: 'yes' },
      options: [{ value: 'jee', label: 'JEE' }, { value: 'neet', label: 'NEET' }, { value: 'olympiad', label: 'Olympiads' }, { value: 'other', label: 'Something else' }] },
    { id: 'exam_hours', text: 'About how many hours a day do you spend on exam prep?', type: 'number',
      show_if: { q: 'exam_prep', op: 'eq', value: 'yes' } },
    { id: 'business_interest', text: 'Do you want to start a real business while you study?', type: 'single',
      options: [{ value: 'yes', label: 'Yes, definitely' }, { value: 'maybe', label: 'Maybe, show me how' }, { value: 'no', label: 'Not right now' }] },
    { id: 'business_stage', text: 'Where are you with your business idea?', type: 'single',
      show_if: { q: 'business_interest', op: 'in', value: ['yes', 'maybe'] },
      options: [{ value: 'none', label: 'I have no idea yet' }, { value: 'idea', label: 'I have an idea' }, { value: 'started', label: 'I have already started' }] },
    { id: 'health_focus', text: 'What would you like to improve about your health?', type: 'multi',
      options: [{ value: 'sleep', label: 'Sleep' }, { value: 'fitness', label: 'Fitness' }, { value: 'nutrition', label: 'Nutrition' }, { value: 'stress', label: 'Stress' }] },
    { id: 'mentor_slot', text: 'When do you prefer your 1:1 mentor sessions?', type: 'single',
      options: [{ value: 'morning', label: 'Morning' }, { value: 'afternoon', label: 'Afternoon' }, { value: 'evening', label: 'Evening' }] },
    { id: 'goal', text: 'In a sentence: what do you want from Alcovia?', type: 'text' },
  ],
  content: [
    { id: 'c_exam', after: 'exam_prep', show_if: { q: 'exam_prep', op: 'eq', value: 'yes' },
      title: 'Exam prep, balanced', body: 'We will plan your study blocks around your exam so prep never crowds out sleep or projects.' },
    { id: 'c_no_exam', after: 'exam_prep', show_if: { q: 'exam_prep', op: 'eq', value: 'no' },
      title: 'No exam pressure', body: 'Great - your time goes to skills, projects and building something real.' },
    { id: 'c_business', after: 'business_interest', show_if: { q: 'business_interest', op: 'in', value: ['yes', 'maybe'] },
      title: 'Launch a real business', body: 'You will get a mentor to take an idea from zero to your first customer.' },
  ],
};
