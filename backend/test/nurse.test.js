// The nurse's patient list, which marks critical patients from their latest vitals
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newPatient } from './helpers.js';

let app, nurse, desk, doctor, registration;

before(async () => {
  app = await startApp();
  [nurse, desk, doctor, registration] =
    await Promise.all(['NRS-001', 'ADT-001', 'DOC-001', 'REG-001'].map(c => app.as(c)));
});

async function admit() {
  const { patient_id } = (await registration.post('/registration/patients', newPatient())).body;
  return (await desk.post('/admission/admit', {
    patient_id, admitting_provider_id: doctor.provider_id, admission_type: 'elective',
  })).body.admission_id;
}
const record = (admission_id, vitals) => nurse.post('/nurse/vitals', { admission_id, ...vitals });
const listed = async (id) => (await nurse.get('/nurse/admissions')).body.find(a => a.admission_id === id);

test('the list has the latest vitals of every patient', async () => {
  const [first, second] = [await admit(), await admit()];
  await record(first, { spo2: 84, heart_rate: 90 });
  await record(first, { spo2: 97, heart_rate: 88 });
  const { body: saved } = await record(second, { spo2: 82.5, temperature: 40.1 });
  const [one, two] = [await listed(first), await listed(second)];
  assert.deepEqual([one.latest_vitals.spo2, one.latest_vitals.heart_rate], [97, 88]);
  assert.deepEqual([two.latest_vitals.spo2, two.latest_vitals.temperature], [82.5, 40.1]);
  assert.equal(two.last_vitals_at, saved.recorded_at);
});

test('a vital left out of a later check keeps its last value', async () => {
  const id = await admit();
  await record(id, { spo2: 84, heart_rate: 90 });
  await record(id, { heart_rate: 95 });
  const { latest_vitals } = await listed(id);
  assert.deepEqual([latest_vitals.spo2, latest_vitals.heart_rate, latest_vitals.systolic_bp], [84, 95, null]);
});

test('a patient without vitals is still listed', async () => {
  const patient = await listed(await admit());
  assert.equal(patient.last_vitals_at, null);
  assert.ok(Object.values(patient.latest_vitals).every(v => v === null));
});
