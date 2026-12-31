// Every route against every role. A route added without a rule below fails.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { startApp } from './helpers.js';

const ACCOUNTS = {
  registration_desk: 'REG-001', admission_desk: 'ADT-001', doctor: 'DOC-001', nurse: 'NRS-001',
  lab_technician: 'LAB-001', verifier: 'VER-001', admin: 'ADM-001',
};
const EVERYONE = Object.keys(ACCOUNTS);

// The first matching rule applies
const RULES = [
  [/^GET \/registration\/patients$/,                          ['registration_desk', 'admission_desk']],
  [/ \/registration\//,                                       ['registration_desk']],
  [/^(GET \/admission\/beds|POST \/admission\/(external-)?transfer)$/, ['admission_desk', 'doctor']],
  [/ \/admission\//,                                          ['admission_desk']],
  [/ \/nurse\//,                                              ['nurse']],
  [/ \/(doctor|loinc|icd)(\/|$)/,                             ['doctor']],
  [/ \/lab\//,                                                ['lab_technician']],
  [/ \/verifier\//,                                           ['verifier']],
  [/^POST \/hie\/adt$/,                                       ['admission_desk', 'doctor']],
  [/^POST \/hie\/lab-result$/,                                ['lab_technician']],
  [/ \/hie\//,                                                ['admin']],
  [/ \/admin\//,                                              ['admin']],
  [/^POST \/auth\/register$/,                                 ['admin']],
  [/^(POST \/auth\/change-password|GET \/auth\/me)$/,         EVERYONE],
];
const PUBLIC = ['POST /auth/login', 'GET /health'];

// Reads the routes from the running app, so new ones are always included
function listRoutes(app) {
  const routes = [];
  const add = (prefix, layer) => {
    for (const method of Object.keys(layer.route.methods)) {
      const path = (prefix + layer.route.path).replace(/^\/api/, '').replace(/\/$/, '');
      routes.push(`${method.toUpperCase()} ${path}`);
    }
  };
  for (const layer of app._router.stack) {
    if (layer.route) add('', layer);
    if (layer.name !== 'router') continue;
    const prefix = layer.regexp.source.replace('\\/?(?=\\/|$)', '').replace('^', '').replaceAll('\\/', '/');
    layer.handle.stack.filter(l => l.route).forEach(l => add(prefix, l));
  }
  return routes;
}

let app, routes, tokens;

before(async () => {
  app = await startApp();
  routes = listRoutes(app.app);
  tokens = Object.fromEntries(await Promise.all(
    EVERYONE.map(async role => [role, (await app.as(ACCOUNTS[role])).token])
  ));
  // Some routes fail on the empty requests below. Only the access decision matters here.
  console.error = () => {};
});

const send = (route, token) => {
  const [method, path] = route.split(' ');
  return app.request(method, path.replace(/:\w+/g, '00000000-0000-0000-0000-000000000000'), { token });
};

test('every route is public or has an access rule', () => {
  assert.ok(routes.length > 60, `only ${routes.length} routes found`);
  const missing = routes.filter(r => !PUBLIC.includes(r) && !RULES.some(([pattern]) => pattern.test(r)));
  assert.deepEqual(missing, []);
});

test('protected routes refuse a missing, invalid, forged or expired token', async () => {
  const badTokens = {
    missing: undefined,
    invalid: 'not-a-token',
    forged:  jwt.sign({ role: 'admin' }, 'some-other-secret'),
    expired: jwt.sign({ role: 'admin' }, process.env.JWT_SECRET, { expiresIn: -10 }),
  };
  for (const route of routes.filter(r => !PUBLIC.includes(r))) {
    for (const [kind, token] of Object.entries(badTokens)) {
      assert.equal((await send(route, token)).status, 401, `${route} with a token that is ${kind}`);
    }
  }
});

test('each role reaches only its own routes', async () => {
  for (const route of routes.filter(r => !PUBLIC.includes(r))) {
    const allowed = RULES.find(([pattern]) => pattern.test(route))[1];
    for (const role of EVERYONE) {
      const { status, body } = await send(route, tokens[role]);
      const refused = status === 403 && body?.error === 'Insufficient permissions';
      assert.notEqual(status, 401, `${route} as ${role}`);
      assert.equal(refused, !allowed.includes(role), `${route} as ${role} returned ${status}`);
    }
  }
});
