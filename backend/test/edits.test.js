// Two clerks editing the same patient: neither may replace the other's changes without knowing
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newPatient, atOnce, statuses } from './helpers.js';

let app, clerk;

before(async () => {
  app = await startApp();
  clerk = await app.as('REG-001');
});

async function register() {
  const { body } = await clerk.post('/registration/patients', newPatient());
  return `/registration/patients/${body.patient_id}`;
}

test('when several clerks save at the same moment, only one save is accepted', async () => {
  const path = await register();
  const results = await atOnce(8, i => clerk.put(path, newPatient({ version: 1, phone: `911111111${i}` })));
  assert.deepEqual(statuses(results), [200, ...Array(7).fill(409)]);

  const accepted = results.find(r => r.status === 200).body;
  const { body: saved } = await clerk.get(path);
  assert.deepEqual([saved.version, saved.phone], [2, accepted.phone]);
  const { body: history } = await clerk.get(`${path}/versions`);
  assert.deepEqual(history.map(v => v.version), [2, 1]);
});

test('a form opened before another edit is refused, and told the latest details', async () => {
  const path = await register();
  await clerk.put(path, newPatient({ version: 1, phone: '9111111111' }));

  const old = await clerk.put(path, newPatient({ version: 1, email: 'a@example.com' }));
  assert.equal(old.status, 409);
  assert.deepEqual([old.body.patient.version, old.body.patient.phone], [2, '9111111111']);
  const { body: saved } = await clerk.get(path);
  assert.deepEqual([saved.version, saved.phone, saved.email], [2, '9111111111', null]);

  const again = newPatient({ version: 2, phone: '9111111111', email: 'a@example.com' });
  assert.equal((await clerk.put(path, again)).status, 200);
});

test('a save that does not say which version it edits is refused', async () => {
  const path = await register();
  for (const version of [undefined, null, '1', 1.5]) {
    assert.equal((await clerk.put(path, newPatient({ version }))).status, 400, String(version));
  }
  assert.equal((await clerk.get(path)).body.version, 1);
});
