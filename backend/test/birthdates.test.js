// Birth dates: never moved by a day, and today is accepted from midnight in India
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newPatient } from './helpers.js';

// A server set to Indian time, where the date used to move back a day
process.env.TZ = 'Asia/Kolkata';

let app, registration, admin;

before(async () => {
  app = await startApp();
  [registration, admin] = await Promise.all(['REG-001', 'ADM-001'].map(c => app.as(c)));
});

const register = (dob) => registration.post('/registration/patients', newPatient({ dob }));
const saved = (id) => app.value('SELECT dob::text FROM patients WHERE patient_id=$1', [id]);

test('editing a patient does not move the birth date', async () => {
  const { patient_id } = (await register('1990-01-05')).body;
  const path = `/registration/patients/${patient_id}`;
  for (let edit = 1; edit <= 3; edit++) {
    const { dob, version } = (await registration.get(path)).body;
    assert.equal(dob, '1990-01-05');
    assert.equal((await registration.put(path, newPatient({ dob, version }))).status, 200);
  }
  assert.equal(await saved(patient_id), '1990-01-05');
  const earlier = await app.rows('SELECT dob::text FROM patient_versions WHERE patient_id=$1', [patient_id]);
  assert.deepEqual(earlier.map(v => v.dob), ['1990-01-05', '1990-01-05', '1990-01-05']);
});

test('FHIR carries the full birth date', async () => {
  const { patient_id } = (await register('1990-01-05')).body;
  assert.equal((await admin.get(`/hie/fhir/Patient/${patient_id}`)).body.birthDate, '1990-01-05');

  const [desk, doctor] = await Promise.all(['ADT-001', 'DOC-001'].map(c => app.as(c)));
  const { admission_id } = (await desk.post('/admission/admit', {
    patient_id, admitting_provider_id: doctor.provider_id, admission_type: 'elective',
  })).body;
  const message = await app.value('SELECT fhir_bundle FROM hie_message_log WHERE admission_id=$1', [admission_id]);
  const patient = message.entry.map(e => e.resource).find(r => r.resourceType === 'Patient');
  assert.equal(patient.birthDate, '1990-01-05');
});

test('a baby born today can be registered just after midnight, but not one born tomorrow', async (t) => {
  // 00:30 on 1 February in India, still 31 January in UTC
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-31T19:00:00Z') });
  assert.equal((await register('2026-02-02')).status, 400);
  const { status, body } = await register('2026-02-01');
  assert.equal(status, 201);
  assert.equal(await saved(body.patient_id), '2026-02-01');
});

test("the database uses the hospital's date in its own birth date check", async () => {
  const { default: pool } = await import('../db.js');
  assert.equal((await pool.query('SHOW timezone')).rows[0].TimeZone, 'Asia/Kolkata');
});

test('a birth date that is not a plain date is refused', async () => {
  for (const dob of ['', 'abc', '05/01/1990', '1990-13-01', null, 19900105]) {
    assert.equal((await register(dob)).status, 400, String(dob));
  }
});
