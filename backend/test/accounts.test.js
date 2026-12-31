// Staff identity, sessions and temporary passwords
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newPatient } from './helpers.js';

let app, admin;

before(async () => {
  app = await startApp();
  admin = await app.as('ADM-001');
});

test('records use the logged-in person, not an ID sent by the browser', async () => {
  const other = await app.value(`SELECT provider_id FROM providers WHERE provider_code='DOC-002'`);
  const fake = { created_by: other, recorded_by: other, author_id: other, doctor_id: other, performed_by: other };
  const [registration, desk, nurse, doctor] =
    await Promise.all(['REG-001', 'ADT-001', 'NRS-001', 'DOC-001'].map(c => app.as(c)));

  const patient = (await registration.post('/registration/patients', newPatient(fake))).body;
  assert.equal(patient.created_by, registration.provider_id);

  const { admission_id } = (await desk.post('/admission/admit', {
    ...fake, patient_id: patient.patient_id, admitting_provider_id: other, admission_type: 'elective',
  })).body;
  assert.equal(await app.value('SELECT performed_by FROM adt_audit_log WHERE admission_id=$1', [admission_id]), desk.provider_id);

  const vitals = await nurse.post('/nurse/vitals', { ...fake, admission_id, heart_rate: 80 });
  assert.equal(vitals.body.recorded_by, nurse.provider_id);
  const note = await nurse.post('/nurse/notes', { ...fake, admission_id, note_content: 'Stable' });
  assert.equal(note.body.author_id, nurse.provider_id);
  const order = await doctor.post('/doctor/orders', { ...fake, admission_id, order_type: 'medication', notes: 'x' });
  assert.equal(order.body.doctor_id, doctor.provider_id);
});

test('deactivation and role changes apply to an open session at once', async () => {
  const nurse = await app.as('NRS-002');
  assert.equal((await nurse.get('/nurse/admissions')).status, 200);

  await admin.post(`/admin/providers/${nurse.provider_id}/deactivate`);
  assert.equal((await nurse.get('/nurse/admissions')).status, 401);
  assert.equal((await app.login('NRS-002')).status, 403);

  await admin.post(`/admin/providers/${nurse.provider_id}/activate`);
  assert.equal((await nurse.get('/nurse/admissions')).status, 200);

  await app.rows(`UPDATE providers SET role='lab_technician' WHERE provider_id=$1`, [nurse.provider_id]);
  assert.equal((await nurse.get('/nurse/admissions')).status, 403);
  assert.equal((await nurse.get('/lab/stats')).status, 200);
});

const HOME = {
  doctor: '/doctor/patients', nurse: '/nurse/admissions', lab_technician: '/lab/stats', verifier: '/verifier/orders',
  admin: '/admin/providers', registration_desk: '/registration/patients', admission_desk: '/admission/beds',
};

test('a new user of any role must change the password before doing anything else', async () => {
  for (const [role, path] of Object.entries(HOME)) {
    const code = `NEW-${role}`;
    const created = await admin.post('/auth/register', { providerCode: code, fullName: 'New User', role, password: 'Start1234' });
    assert.equal(created.status, 201, role);

    const user = await app.as(code, 'Start1234');
    const blocked = await user.get(path);
    assert.deepEqual([blocked.status, blocked.body.code], [403, 'PASSWORD_CHANGE_REQUIRED'], role);

    const change = (currentPassword, newPassword) => user.post('/auth/change-password', { currentPassword, newPassword });
    assert.equal((await change('wrong', 'Fresh1234')).status, 400, 'wrong current password');
    assert.equal((await change('Start1234', 'weak')).status, 400, 'weak password');
    assert.equal((await change('Start1234', 'Start1234')).status, 400, 'same password');
    assert.equal((await change('Start1234', 'Fresh1234')).status, 200);
    assert.equal((await user.get(path)).status, 200, role);
  }
});

test('a password reset stops the open session and the old password', async () => {
  const nurse = await app.as('NRS-001');
  const reset = await admin.post(`/admin/providers/${nurse.provider_id}/reset-password`);
  assert.equal(reset.status, 200);

  assert.equal((await nurse.get('/nurse/admissions')).body.code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await app.login('NRS-001')).status, 401);
  const next = await app.login('NRS-001', reset.body.temporary_password);
  assert.deepEqual([next.status, next.body.password_must_change], [200, true]);
});
