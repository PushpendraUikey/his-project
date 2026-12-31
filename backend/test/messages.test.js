// FHIR messages received from other systems
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, atOnce, statuses } from './helpers.js';

let app, admin;

before(async () => {
  app = await startApp();
  admin = await app.as('ADM-001');
});

const bundle = (id, changes) => ({
  resourceType: 'Bundle', id, type: 'message',
  entry: [{ resource: { resourceType: 'Patient', id: 'p1' } }], ...changes,
});
const receive = (body, contentType = 'application/fhir+json') => app.request('POST', '/hie/receive', {
  token: admin.token, body, headers: { 'Content-Type': contentType, 'X-Source-System': 'City Hospital' },
});
const stored = (id) => app.rows('SELECT * FROM hie_message_log WHERE message_id=$1', [id]);

test('a received message is stored unchanged and listed', async () => {
  const sent = bundle('in-1');
  const { status, body } = await receive(sent);
  assert.deepEqual([status, body], [200, { status: 'acknowledged', bundle_id: 'in-1' }]);
  const [message] = await stored('in-1');
  assert.deepEqual(message.fhir_bundle, sent);
  assert.deepEqual([message.direction, message.source_system], ['inbound', 'City Hospital']);
  const { body: list } = await admin.get('/hie/messages?type=INBOUND');
  assert.ok(list.messages.some(m => m.message_id === 'in-1'));
});

test('plain JSON is accepted too', async () => {
  assert.equal((await receive(bundle('in-json'), 'application/json')).status, 200);
});

test('copies of a message are acknowledged but stored once', async () => {
  assert.deepEqual(statuses(await atOnce(3, () => receive(bundle('in-2')))), [200, 200, 200]);
  assert.equal((await stored('in-2')).length, 1);
});

test('a different message with a used ID is refused', async () => {
  await receive(bundle('in-3'));
  assert.equal((await receive(bundle('in-3', { entry: [] }))).status, 409);
  assert.equal((await stored('in-3'))[0].fhir_bundle.entry.length, 1);
});

test('anything that is not a bundle is refused', async () => {
  assert.equal((await receive({ resourceType: 'Patient' })).status, 400);
  assert.equal((await receive({})).status, 400);
});
