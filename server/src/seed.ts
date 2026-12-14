import type { Db } from './db.js';
import { seedTemplates } from './templates.js';
import { DEFAULT_TREE } from './questions.js';

export async function seed(db: Db) {
  await seedTemplates(db);
  const trees = await db.query('select 1 from question_trees limit 1');
  if (!trees.rows.length) await db.query('insert into question_trees(tree, created_at) values ($1::jsonb, $2)', [JSON.stringify(DEFAULT_TREE), new Date()]);
  const cros = await db.query('select 1 from cros limit 1');
  if (!cros.rows.length) {
    for (const [n, p, e] of [
      ['Riya Sharma', '+919810000011', 'riya.cro@alcovia.test'],
      ['Aman Verma', '+919810000022', 'aman.cro@alcovia.test'],
    ]) await db.query('insert into cros(name, phone, email) values ($1,$2,$3)', [n, p, e]);
  }
}
