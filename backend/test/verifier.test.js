// Machine results stay hidden until a verifier approves them.
// Each machine run takes 3 seconds.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startApp, statuses } from './helpers.js';

let app, doctor, lab, verifier, admissionId, machineId;

before(async () => {
  app = await startApp();
  [doctor, lab, verifier] = await Promise.all(['DOC-001', 'LAB-001', 'VER-001'].map(c => app.as(c)));
  admissionId = await app.value(`SELECT admission_id FROM admissions WHERE status='admitted' LIMIT 1`);
  machineId = (await lab.get('/lab/machines')).body[0].id;
});

async function collectedOrder(...names) {
  const { body } = await doctor.post('/doctor/orders', {
    admission_id: admissionId, order_type: 'lab', tests: names.map(testName => ({ testName })),
  });
  await lab.patch(`/lab/orders/${body.lab_order_id}/collect`, { specimen_type: 'Serum' });
  return body.lab_order_id;
}

const startMachine = (id) => lab.post(`/lab/orders/${id}/process`, { machine_id: machineId });
const orderStatus = (id) => app.value('SELECT order_status FROM lab_orders WHERE lab_order_id=$1', [id]);

async function runMachine(id) {
  assert.equal((await startMachine(id)).status, 200);
  for (let i = 0; i < 100 && await orderStatus(id) !== 'resulted'; i++) await sleep(100);
  assert.equal(await orderStatus(id), 'resulted');
}

const inQueue = async (id) => (await verifier.get('/verifier/orders')).body.find(o => o.lab_order_id === id);
const waiting = async (id) =>
  (await inQueue(id)).tests.filter(t => t.result_status === 'preliminary').map(t => t.result_id);
const review = (id, decision, resultIds) =>
  verifier.post(`/verifier/orders/${id}/${decision}`, { result_ids: resultIds });

async function doctorSees(id) {
  const number = await app.value('SELECT order_number FROM lab_orders WHERE lab_order_id=$1', [id]);
  return (await doctor.get(`/doctor/patient/${admissionId}`)).body.labs.find(l => l.order_number === number);
}
const messages = (id) => app.rows('SELECT fhir_bundle, triggered_by FROM hie_message_log WHERE lab_order_id=$1', [id]);

test('machine results are hidden until approved, then released with their label', async () => {
  const id = await collectedOrder('Alpha', 'Beta');
  await runMachine(id);

  let seen = await doctorSees(id);
  assert.equal(seen.order_status, 'awaiting verification');
  for (const t of seen.tests) {
    assert.deepEqual([t.status, t.result, t.text_value, t.flag], ['awaiting verification', null, null, null]);
  }
  assert.equal((await messages(id)).length, 0);
  assert.equal((await lab.post('/hie/lab-result', { lab_order_id: id })).status, 409);

  assert.equal((await review(id, 'approve', await waiting(id))).status, 200);

  seen = await doctorSees(id);
  assert.equal(seen.order_status, 'verified');
  for (const t of seen.tests) {
    assert.equal(typeof t.result, 'number');
    assert.equal(t.text_value, 'Simulated Result');
  }
  const sent = await messages(id);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].triggered_by, verifier.provider_id);
  const resources = sent[0].fhir_bundle.entry.map(e => e.resource);
  assert.equal(resources.find(r => r.resourceType === 'DiagnosticReport').status, 'final');
  for (const o of resources.filter(r => r.resourceType === 'Observation')) {
    assert.equal(o.status, 'final');
    assert.equal(o.note[0].text, 'Simulated Result');
  }
});

test('the flag matches the value', async () => {
  const id = await collectedOrder(...Array.from({ length: 30 }, (_, i) => `T${i}`));
  await runMachine(id);
  for (const { result_numeric: n, flag } of (await inQueue(id)).tests) {
    assert.equal(flag, n < 10 ? 'L' : n > 90 ? 'H' : 'N', `value ${n}`);
  }
});

test('rejected results are kept as cancelled and the order can run again', async () => {
  const id = await collectedOrder('Gamma');
  await runMachine(id);
  const first = await waiting(id);
  assert.equal((await review(id, 'reject', first)).status, 200);
  assert.equal(await orderStatus(id), 'collected');
  const [kept] = await app.rows('SELECT result_status, validated_by FROM lab_results WHERE result_id=$1', first);
  assert.deepEqual(kept, { result_status: 'cancelled', validated_by: verifier.provider_id });

  await runMachine(id);
  assert.equal((await review(id, 'approve', first)).status, 409, 'approval of the earlier results');
  assert.equal((await inQueue(id)).tests.length, 1);
});

test('approval must cover exactly the waiting results, and one decision wins', async () => {
  const id = await collectedOrder('Delta', 'Epsilon');
  await runMachine(id);
  const ids = await waiting(id);
  assert.equal((await review(id, 'approve', undefined)).status, 409);
  assert.equal((await review(id, 'approve', ids.slice(1))).status, 409);
  const both = await Promise.all([review(id, 'approve', ids), review(id, 'reject', ids)]);
  assert.deepEqual(statuses(both), [200, 409]);
});

test('starting the machine twice runs it once', async () => {
  const id = await collectedOrder('Zeta');
  assert.deepEqual(statuses(await Promise.all([startMachine(id), startMachine(id)])), [200, 409]);
  await sleep(3500);
  assert.equal((await waiting(id)).length, 1);
});

test('a result typed in during a machine run is kept and needs no verifier', async () => {
  const id = await collectedOrder('Manual', 'Machine');
  await startMachine(id);
  const testId = await app.value(`SELECT order_test_id FROM lab_order_tests WHERE lab_order_id=$1 AND test_name='Manual'`, [id]);
  assert.equal((await lab.post('/lab/results', { lab_order_id: id, order_test_id: testId, numeric_value: 7 })).status, 201);
  await sleep(3500);
  assert.equal((await waiting(id)).length, 1);
  const seen = Object.fromEntries((await doctorSees(id)).tests.map(t => [t.test_name, t.result]));
  assert.deepEqual(seen, { Manual: 7, Machine: null });
});
