// Birth dates are kept exactly as entered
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
    const { dob } = (await registration.get(path)).body;
    assert.equal(dob, '1990-01-05');
    assert.equal((await registration.put(path, newPatient({ dob }))).status, 200);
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
