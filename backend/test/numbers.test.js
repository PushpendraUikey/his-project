// Unique patient, admission and lab order numbers, also with many requests at once
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newPatient, atOnce } from './helpers.js';

let app, desk, doctor, registration, patientId;

before(async () => {
  app = await startApp();
  [desk, doctor, registration] = await Promise.all(['ADT-001', 'DOC-001', 'REG-001'].map(c => app.as(c)));
  patientId = await app.value('SELECT patient_id FROM patients LIMIT 1');
});

const register = () => registration.post('/registration/patients', newPatient());
const admit = () => desk.post('/admission/admit', {
  patient_id: patientId, admitting_provider_id: doctor.provider_id, admission_type: 'elective',
});

function assertAllUnique(numbers, count, format) {
  assert.equal(new Set(numbers).size, count);
  for (const number of numbers) assert.match(number, format);
}

test('100 patients registered at once get different numbers', async () => {
  const results = await atOnce(100, register);
  assert.ok(results.every(r => r.status === 201));
  assertAllUnique(results.map(r => r.body.mrn), 100, /^MRN-\d{8}-\d{5}$/);
});

// The server has 10 database connections: waiting for a second one used to freeze it
test('25 admissions, then 25 lab orders at once: all succeed with different numbers', async () => {
  const admissions = await atOnce(25, admit);
  assert.ok(admissions.every(r => r.status === 201));
  assertAllUnique(admissions.map(r => r.body.admission_number), 25, /^ADM-\d{8}-\d{5}$/);

  const orders = await atOnce(25, i => doctor.post('/doctor/orders', {
    admission_id: admissions[i].body.admission_id, order_type: 'lab', tests: [{ testName: 'Glucose' }],
  }));
  assert.ok(orders.every(r => r.status === 201));
  const saved = await app.rows('SELECT order_number FROM lab_orders WHERE lab_order_id = ANY($1::uuid[])',
    [orders.map(r => r.body.lab_order_id)]);
  assertAllUnique(saved.map(r => r.order_number), 25, /^LAB-\d{8}-\d{5}$/);

  const unsent = await app.value(
    `SELECT count(*)::int FROM admissions a WHERE admission_id = ANY($1::uuid[]) AND NOT EXISTS
       (SELECT 1 FROM hie_message_log h WHERE h.admission_id=a.admission_id AND event_type='ADMIT')`,
    [admissions.map(r => r.body.admission_id)]);
  assert.equal(unsent, 0, 'admissions without a FHIR message');
});

test('numbers carry the date in India, also before 05:30 when it is still yesterday in UTC', async (t) => {
  const numbersAt = async (now) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
    try {
      const { mrn } = (await register()).body;
      const { admission_id, admission_number } = (await admit()).body;
      const { body } = await doctor.post('/doctor/orders', {
        admission_id, order_type: 'lab', tests: [{ testName: 'Glucose' }],
      });
      const order_number = await app.value(
        'SELECT order_number FROM lab_orders WHERE lab_order_id=$1', [body.lab_order_id]);
      return [mrn, admission_number, order_number].map(number => number.slice(0, 12));
    } finally { t.mock.timers.reset(); }
  };
  // 23:59 on 31 January and 00:00 on 1 February in India
  assert.deepEqual(await numbersAt('2026-01-31T18:29:00Z'), ['MRN-20260131', 'ADM-20260131', 'LAB-20260131']);
  assert.deepEqual(await numbersAt('2026-01-31T18:30:00Z'), ['MRN-20260201', 'ADM-20260201', 'LAB-20260201']);
});

test('a number is not reused after a record is deleted', async () => {
  const deleted = (await register()).body;
  await app.rows('DELETE FROM patients WHERE patient_id=$1', [deleted.patient_id]);
  const next = await register();
  assert.equal(next.status, 201);
  assert.notEqual(next.body.mrn, deleted.mrn);
});

test('numbers keep growing past 99999', async () => {
  await app.rows(`SELECT setval('patient_mrn_seq', 99999), setval('admission_number_seq', 99999)`);
  assert.match((await register()).body.mrn, /-100000$/);
  assert.match((await admit()).body.admission_number, /-100000$/);
});
