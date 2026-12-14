import { describe, it, expect } from 'vitest';
import { DEFAULT_TREE, nextQuestion, visibleContent, validateTree, validateAnswer, evalCond, type Answers, type Tree } from '../src/questions';

function walk(tree: Tree, pick: (qid: string) => unknown) {
  const answers: Answers = {};
  const asked: string[] = [];
  for (let i = 0; i < 50; i++) {
    const q = nextQuestion(tree, answers);
    if (!q) break;
    asked.push(q.id);
    answers[q.id] = pick(q.id);
  }
  return { asked, answers };
}

describe('question decision model', () => {
  it('default tree is valid', () => expect(validateTree(DEFAULT_TREE)).toEqual([]));

  it('never asks exam questions to a student who is not preparing for an exam', () => {
    const { asked } = walk(DEFAULT_TREE, (id) => (id === 'exam_prep' ? 'no' : id === 'business_interest' ? 'no' : id === 'health_focus' ? ['sleep'] : id === 'goal' ? 'x' : id === 'grade' ? '9' : 'morning'));
    expect(asked).not.toContain('exam_which');
    expect(asked).not.toContain('exam_hours');
    expect(asked).not.toContain('business_stage');
  });

  it('asks exam follow-ups when preparing', () => {
    const { asked } = walk(DEFAULT_TREE, (id) => (id === 'exam_prep' ? 'yes' : id === 'exam_hours' ? 3 : id === 'health_focus' ? ['sleep'] : id === 'goal' ? 'x' : id === 'exam_which' ? 'jee' : id === 'business_interest' ? 'no' : '10'));
    expect(asked).toContain('exam_which');
    expect(asked).toContain('exam_hours');
  });

  it('INVARIANT: over every answer path, every asked question and shown content satisfies its own condition', () => {
    const opts = (id: string): unknown[] => {
      const q = DEFAULT_TREE.questions.find((x) => x.id === id)!;
      if (q.type === 'single') return q.options!.map((o) => o.value);
      if (q.type === 'multi') return [[q.options![0].value]];
      if (q.type === 'number') return [2];
      return ['text'];
    };
    let paths = 0;
    const explore = (answers: Answers) => {
      const q = nextQuestion(DEFAULT_TREE, answers);
      for (const c of visibleContent(DEFAULT_TREE, answers)) expect(evalCond(c.show_if, answers)).toBe(true);
      if (!q) { paths++; return; }
      expect(evalCond(q.show_if, answers)).toBe(true);
      for (const v of opts(q.id)) explore({ ...answers, [q.id]: v });
    };
    explore({});
    expect(paths).toBeGreaterThan(10);
  });

  it('shows only content matching answers (no exam content for non-exam students)', () => {
    const c = visibleContent(DEFAULT_TREE, { grade: '9', exam_prep: 'no' }).map((x) => x.id);
    expect(c).toEqual(['c_no_exam']);
  });

  it('rules can jump forward and END', () => {
    const t: Tree = { content: [], questions: [
      { id: 'a', text: 'a', type: 'single', options: [{ value: 'x', label: 'x' }, { value: 'y', label: 'y' }], rules: [{ when: { q: 'a', op: 'eq', value: 'x' }, goto: 'c' }] },
      { id: 'b', text: 'b', type: 'text' },
      { id: 'c', text: 'c', type: 'text', rules: [{ when: { q: 'c', op: 'answered' }, goto: 'END' }] },
      { id: 'd', text: 'd', type: 'text' },
    ] };
    expect(validateTree(t)).toEqual([]);
    expect(walk(t, (id) => (id === 'a' ? 'x' : 'hi')).asked).toEqual(['a', 'c']);
    expect(walk(t, (id) => (id === 'a' ? 'y' : 'hi')).asked).toEqual(['a', 'b', 'c']);
  });

  it('rejects trees that could contradict: dependency on a later question, backwards jumps, unknown refs', () => {
    const bad: Tree = { content: [], questions: [
      { id: 'a', text: 'a', type: 'text', show_if: { q: 'b', op: 'eq', value: 'x' } },
      { id: 'b', text: 'b', type: 'text', rules: [{ when: { q: 'b', op: 'answered' }, goto: 'a' }, { when: { q: 'zzz', op: 'answered' }, goto: 'END' }] },
    ] };
    const errs = validateTree(bad).join('\n');
    expect(errs).toMatch(/EARLIER/);
    expect(errs).toMatch(/FORWARD/);
    expect(errs).toMatch(/unknown question "zzz"/);
  });

  it('validates answers against options', () => {
    const q = DEFAULT_TREE.questions[0];
    expect(validateAnswer(q, '9')).toBeNull();
    expect(validateAnswer(q, 'hacker')).not.toBeNull();
  });
});
