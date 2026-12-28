// The migrations in the README, run on a database that already has everything
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { startApp, readSql } from './helpers.js';

const FOLDER = 'backend/migrations/';
let app, listed;

before(async () => {
  app = await startApp();
  const section = readSql('README.md').split('Files in `backend/migrations/`:')[1].split('Each file is safe')[0];
  listed = [...section.matchAll(/`(\w+\.sql)`/g)].map(m => m[1]);
});

const schema = async () => ({
  columns: await app.rows(
    `SELECT table_name, column_name, data_type, column_default, is_nullable, character_maximum_length
     FROM information_schema.columns WHERE table_schema='public' ORDER BY 1, 2`),
  constraints: await app.rows(
    `SELECT conrelid::regclass::text AS table_name, conname, pg_get_constraintdef(oid) AS rule
     FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY 1, 2`),
  indexes: await app.rows(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1`),
});

test('the README lists every migration file', () => {
  assert.deepEqual([...listed].sort(), readdirSync(new URL('../migrations/', import.meta.url)).sort());
});

test('running every migration again changes neither the tables nor the records', async () => {
  const counts = () => app.rows(
    `SELECT (SELECT count(*) FROM patients) AS patients, (SELECT count(*) FROM admissions) AS admissions,
            (SELECT count(*) FROM lab_results WHERE result_status='final') AS released_results`);
  const before = { schema: await schema(), counts: await counts() };
  for (const file of listed) await app.rows(readSql(FOLDER + file));
  assert.deepEqual({ schema: await schema(), counts: await counts() }, before);
});

test('earlier simulated results go to the verifier, checked ones stay released', async () => {
  const tests = await app.rows(`SELECT order_test_id FROM lab_order_tests WHERE individual_status='pending' LIMIT 2`);
  const checker = await app.value(`SELECT provider_id FROM providers WHERE provider_code='LAB-001'`);
  const add = (testId, validatedBy) => app.value(
    `INSERT INTO lab_results (order_test_id, validated_by, numeric_value, text_value)
     VALUES ($1, $2, 50, 'Simulated Result') RETURNING result_id`, [testId, validatedBy]);
  const unchecked = await add(tests[0].order_test_id, null);
  const checked = await add(tests[1].order_test_id, checker);

  await app.rows(readSql(FOLDER + 'lab_machine_results_unverified.sql'));

  const status = (id) => app.value('SELECT result_status FROM lab_results WHERE result_id=$1', [id]);
  assert.equal(await status(unchecked), 'preliminary');
  assert.equal(await status(checked), 'final');
});
