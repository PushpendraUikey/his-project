// Results typed in by a technician
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, atOnce, statuses } from './helpers.js';

let app, doctor, lab, admissionId;

before(async () => {
  app = await startApp();
  [doctor, lab] = await Promise.all(['DOC-001', 'LAB-001'].map(c => app.as(c)));
  admissionId = await app.value(`SELECT admission_id FROM admissions WHERE status='admitted' LIMIT 1`);
});

async function order(...names) {
  const { body } = await doctor.post('/doctor/orders', {
    admission_id: admissionId, order_type: 'lab',
    tests: names.map(name => ({ loincCode: '2345-7', testName: name })),
  });
  const tests = await app.rows('SELECT test_name, order_test_id FROM lab_order_tests WHERE lab_order_id=$1', [body.lab_order_id]);
  const testId = Object.fromEntries(tests.map(t => [t.test_name, t.order_test_id]));
  return {
    id: body.lab_order_id,
    enter: (name, result) =>
      lab.post('/lab/results', { lab_order_id: body.lab_order_id, order_test_id: testId[name], ...result }),
  };
}

async function doctorSees(orderId) {
  const number = await app.value('SELECT order_number FROM lab_orders WHERE lab_order_id=$1', [orderId]);
  return (await doctor.get(`/doctor/patient/${admissionId}`)).body.labs.find(l => l.order_number === number);
}

const messages = (orderId) =>
  app.rows('SELECT fhir_bundle, triggered_by FROM hie_message_log WHERE lab_order_id=$1', [orderId]);
const resources = (message, type) =>
  message.fhir_bundle.entry.map(e => e.resource).filter(r => r.resourceType === type);

test('a result of zero is kept, not treated as empty', async () => {
  const { id, enter } = await order('Glucose');
  assert.equal((await enter('Glucose', { numeric_value: 0, reference_range_low: 0, unit: 'mg/dL' })).status, 201);
  assert.equal((await doctorSees(id)).tests[0].result, 0);
  assert.equal(resources((await messages(id))[0], 'Observation')[0].valueQuantity.value, 0);
});

test('a small result reaches the doctor and the message unchanged', async () => {
  const values = { Troponin: 0.004, Smallest: 0.000001 };
  const { id, enter } = await order(...Object.keys(values));
  for (const [name, numeric_value] of Object.entries(values)) {
    assert.equal((await enter(name, { numeric_value, unit: 'ng/mL' })).status, 201, name);
  }
  const seen = (await doctorSees(id)).tests;
  const sent = resources((await messages(id))[0], 'Observation');
  for (const [name, value] of Object.entries(values)) {
    assert.equal(seen.find(t => t.test_name === name).result, value);
    assert.equal(sent.find(o => o.code.text === name).valueQuantity.value, value);
  }
});

test('a result with more decimals than the database keeps is refused, not changed', async () => {
  const { id, enter } = await order('Tiny');
  for (const numeric_value of [0.0000001, 1.1234567, 'abc']) {
    assert.equal((await enter('Tiny', { numeric_value })).status, 400, String(numeric_value));
  }
  assert.equal((await doctorSees(id)).tests[0].result, null);
  assert.equal((await enter('Tiny', { numeric_value: 0.1 })).status, 201);
});

test('every flag is saved, shown to the doctor and sent in the message', async () => {
  const sentAs = { N: 'N', L: 'L', H: 'H', LL: 'LL', HH: 'HH', A: 'A', POS: 'A', NEG: 'N' };
  const flags = Object.keys(sentAs);
  const { id, enter } = await order(...flags);
  for (const flag of flags) {
    assert.equal((await enter(flag, { text_value: 'x', abnormal_flag: flag })).status, 201, flag);
  }
  const seen = (await doctorSees(id)).tests;
  const sent = resources((await messages(id))[0], 'Observation');
  for (const flag of flags) {
    assert.equal(seen.find(t => t.test_name === flag).flag, flag);
    assert.equal(sent.find(o => o.code.text === flag).interpretation[0].coding[0].code, sentAs[flag]);
  }
});

test('the message is sent once, when the last result is in, under the technician', async () => {
  const { id, enter } = await order('First', 'Second');
  await enter('First', { numeric_value: 1 });
  assert.equal((await messages(id)).length, 0);
  await enter('Second', { numeric_value: 2 });
  const sent = await messages(id);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].triggered_by, lab.provider_id);
  assert.equal(resources(sent[0], 'DiagnosticReport')[0].status, 'final');
});

test('the message carries the time of the result, not the time of sending', async () => {
  const { id, enter } = await order('Timed');
  const { body } = await enter('Timed', { numeric_value: 1 });
  assert.equal(resources((await messages(id))[0], 'Observation')[0].effectiveDateTime, body.resulted_at);
});

test('a test accepts one result, even with two sent at once', async () => {
  const { enter } = await order('Once');
  assert.deepEqual(statuses(await atOnce(2, () => enter('Once', { numeric_value: 5 }))), [201, 409]);
});

test('the doctor sees the names of tests ordered from the hospital list', async () => {
  const { body } = await doctor.get('/doctor/patient/e0000001-0000-0000-0000-000000000001');
  const tests = body.labs.flatMap(l => l.tests);
  assert.ok(tests.length > 0);
  assert.ok(tests.every(t => t.test_name));
});
