// The patient's history: what each edit changed, when and by whom
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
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
  await second.put(path, newPatient({ version: 1, phone: '9111111111', dob: '1990-02-02' }));
  await first.put(path, newPatient({
    version: 2, phone: '9111111111', dob: '1990-02-02', address, email: 'a@example.com',
  }));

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

test('the patient list has the names of who registered and who last edited each patient', async () => {
  const { body: patient } = await first.post('/registration/patients', newPatient());
  const names = async () => {
    const { body } = await first.get(`/registration/patients?q=${patient.mrn}`);
    return body.map(p => [p.created_by_name, p.updated_by_name]);
  };
  assert.deepEqual(await names(), [[first.full_name, null]]);

  const edit = newPatient({ version: 1, phone: '9111111111' });
  await second.put(`/registration/patients/${patient.patient_id}`, edit);
  assert.deepEqual(await names(), [[first.full_name, 'Second Clerk']]);

  // The form adds the details from a refused save to the list, so they need the names too
  const { status, body } = await first.put(`/registration/patients/${patient.patient_id}`, edit);
  assert.deepEqual([status, body.patient.created_by_name, body.patient.updated_by_name],
    [409, first.full_name, 'Second Clerk']);
});

test('an unknown patient is not found', async () => {
  assert.equal((await first.get('/registration/patients/00000000-0000-0000-0000-000000000000/versions')).status, 404);
});

test('an edit saved while the history is being read does not mix old and new details', async () => {
  const { body: { patient_id: id } } = await first.post('/registration/patients', newPatient());
  const locks = (granted) => `EXISTS (SELECT 1 FROM pg_locks WHERE granted = ${granted}
    AND relation = 'patient_versions'::regclass AND (NOT granted OR mode = 'AccessExclusiveLock'))`;

  // Holds the versions table until the history request is waiting to read it, then saves an edit.
  // If the patient were read separately, before the versions, it would still have the old details.
  const edit = app.rows(`
    BEGIN;
    LOCK TABLE patient_versions;
    DO $$ BEGIN
      FOR i IN 1..1000 LOOP
        IF ${locks(false)} THEN RETURN; END IF;
        PERFORM pg_sleep(0.01);
      END LOOP;
      RAISE EXCEPTION 'The history request never read the versions';
    END $$;
    INSERT INTO patient_versions (patient_id, version, mrn, first_name, last_name, dob, gender, phone, address)
      SELECT patient_id, version, mrn, first_name, last_name, dob, gender, phone, address
      FROM patients WHERE patient_id = '${id}';
    UPDATE patients SET phone = '9222222222', version = 2 WHERE patient_id = '${id}';
    COMMIT;`);
  while (!(await app.value(`SELECT ${locks(true)}`))) await sleep(10);
  const [{ body: during }] = await Promise.all([first.get(`/registration/patients/${id}/versions`), edit]);
  const { body: later } = await first.get(`/registration/patients/${id}/versions`);
  assert.deepEqual(later.map(v => [v.version, v.changes]), [
    [2, [{ field: 'phone', from: '9000000000', to: '9222222222' }]],
    [1, []],
  ]);
  // The history from just before the edit or from just after it, never a mix
  assert.deepEqual(during, later.slice(-during.length));
});
