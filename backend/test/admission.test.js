// A bed holds one patient at a time, through admission, transfer and discharge
import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newPatient, atOnce, statuses } from './helpers.js';

let app, desk, doctor, registration;
let beds; // free beds, renewed for each test

before(async () => {
  app = await startApp();
  [desk, doctor, registration] = await Promise.all(['ADT-001', 'DOC-001', 'REG-001'].map(c => app.as(c)));
});

beforeEach(async () => {
  beds = (await desk.get('/admission/beds')).body.filter(b => b.ward_type !== 'emergency').map(b => b.bed_id);
});

async function admit(bedId) {
  const patient = (await registration.post('/registration/patients', newPatient())).body;
  return desk.post('/admission/admit', {
    patient_id: patient.patient_id, bed_id: bedId,
    admitting_provider_id: doctor.provider_id, admission_type: 'elective',
  });
}
const approve = (admissionId, decision) =>
  doctor.post('/doctor/approve-discharge', { admission_id: admissionId, decision });
const discharge = (admissionId) => desk.post('/admission/discharge', { admission_id: admissionId });
const bedStatus = (bedId) => app.value('SELECT status FROM beds WHERE bed_id=$1', [bedId]);

test('admitting a patient occupies the bed', async () => {
  assert.equal((await admit(beds[0])).status, 201);
  assert.equal(await bedStatus(beds[0]), 'occupied');
});

test('an occupied bed is refused and no admission is saved', async () => {
  await admit(beds[0]);
  const count = await app.value('SELECT count(*) FROM admissions');
  const second = await admit(beds[0]);
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'This bed is no longer available. Please choose another bed.');
  assert.equal(await app.value('SELECT count(*) FROM admissions'), count);
});

test('two desks choosing the same bed at once: one succeeds', async () => {
  assert.deepEqual(statuses(await atOnce(2, () => admit(beds[0]))), [201, 409]);
});

test('beds being cleaned, repaired or reserved are refused', async () => {
  for (const status of ['dirty', 'maintenance', 'reserved']) {
    await app.rows('UPDATE beds SET status=$1 WHERE bed_id=$2', [status, beds[0]]);
    assert.equal((await admit(beds[0])).status, 409, status);
  }
  await app.rows(`UPDATE beds SET status='available' WHERE bed_id=$1`, [beds[0]]);
});

test('a transfer frees the old bed, and is refused if the new bed is taken', async () => {
  const { admission_id } = (await admit(beds[0])).body;
  await admit(beds[1]);
  await approve(admission_id, 'transfer');
  const transfer = (bedId) => doctor.post('/admission/transfer', { admission_id, to_bed_id: bedId });

  assert.equal((await transfer(beds[1])).status, 409);
  assert.equal(await bedStatus(beds[0]), 'occupied');

  assert.equal((await transfer(beds[2])).status, 201);
  assert.equal(await bedStatus(beds[0]), 'available');
  assert.equal(await bedStatus(beds[2]), 'occupied');
});

test('a repeated discharge does not free the bed of the next patient', async () => {
  const { admission_id } = (await admit(beds[0])).body;
  await approve(admission_id, 'discharge');
  assert.equal((await discharge(admission_id)).status, 200);
  assert.equal(await bedStatus(beds[0]), 'available');

  assert.equal((await admit(beds[0])).status, 201);
  assert.equal((await discharge(admission_id)).status, 409);
  assert.equal(await bedStatus(beds[0]), 'occupied');
});

test('an occupied bed cannot be marked free by hand', async () => {
  await admit(beds[0]);
  assert.equal((await desk.patch(`/admission/beds/${beds[0]}/status`, { status: 'available' })).status, 409);
  assert.equal(await bedStatus(beds[0]), 'occupied');
});

test('pending approvals include patients without a bed and drop approved ones', async () => {
  const { admission_id } = (await admit(null)).body;
  const listed = async () =>
    (await doctor.get('/doctor/pending-approvals')).body.some(a => a.admission_id === admission_id);
  assert.equal(await listed(), true);
  await approve(admission_id, 'discharge');
  assert.equal(await listed(), false);
});
