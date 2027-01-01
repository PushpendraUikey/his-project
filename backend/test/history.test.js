// The patient's history: what each edit changed, when and by whom
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newPatient } from './helpers.js';

let app, first, second, path;

before(async () => {
  app = await startApp();
  const admin = await app.as('ADM-001');
  const { status } = await admin.post('/auth/register', {
    providerCode: 'REG-900', fullName: 'Second Clerk', role: 'registration_desk', password: 'Temporary1',
  });
  assert.equal(status, 201);
  await app.rows(`UPDATE providers SET password_must_change=false WHERE provider_code='REG-900'`);
  first = await app.as('REG-001');
  second = await app.as('REG-900', 'Temporary1');
  const { body } = await first.post('/registration/patients', newPatient());
  path = `/registration/patients/${body.patient_id}`;
});

test('each entry shows what that edit changed and who made it, newest first', async () => {
  const address = { ...newPatient().address, city: 'Mumbai' };
  await second.put(path, newPatient({ phone: '9111111111', dob: '1990-02-02' }));
  await first.put(path, newPatient({ phone: '9111111111', dob: '1990-02-02', address, email: 'a@example.com' }));

  const { status, body } = await first.get(`${path}/versions`);
  assert.equal(status, 200);
  assert.deepEqual(body.map(({ version, changed_by, changes }) => ({ version, changed_by, changes })), [
    { version: 3, changed_by: first.full_name, changes: [
      { field: 'email', from: null, to: 'a@example.com' },
      { field: 'address', from: newPatient().address, to: address },
    ] },
    { version: 2, changed_by: 'Second Clerk', changes: [
      { field: 'dob', from: '1990-01-01', to: '1990-02-02' },
      { field: 'phone', from: '9000000000', to: '9111111111' },
    ] },
    { version: 1, changed_by: first.full_name, changes: [] },
  ]);
  const times = body.map(v => Date.parse(v.changed_at));
  assert.ok(times[0] >= times[1] && times[1] >= times[2]);
});

test('a patient who was never edited has only the registration', async () => {
  const { body } = await first.post('/registration/patients', newPatient());
  const history = (await first.get(`/registration/patients/${body.patient_id}/versions`)).body;
  assert.deepEqual(history.map(v => [v.version, v.changed_at]), [[1, body.created_at]]);
});

test('an unknown patient is not found', async () => {
  assert.equal((await first.get('/registration/patients/00000000-0000-0000-0000-000000000000/versions')).status, 404);
});
