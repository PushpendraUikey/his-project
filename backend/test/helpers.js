// Starts the real server on a new temporary database, one for each test file.
// The database in backend/.env is never opened: only its login settings are used.
import { readFileSync } from 'node:fs';
import { after } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import dotenv from 'dotenv';
import pg from 'pg';

dotenv.config();

const ROOT = new URL('../../', import.meta.url);
const TEST_DB = `his_test_${process.pid}_${Date.now()}`;

export const readSql = (path) => readFileSync(new URL(path, ROOT), 'utf8');

const connection = {
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT || '5432'),
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD || '',
};

async function onServer(sql) {
  const client = new pg.Client({ ...connection, database: 'postgres' });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}

let pool, server;
// The tests' own connections, so they can still look when the server is frozen
const db = new pg.Pool({ ...connection, database: TEST_DB, max: 2 });

// Registered here, not in startApp, so that it runs after the last test in the file
after(async () => {
  server?.closeAllConnections();
  server?.close();
  await db.end();
  // A frozen server never returns its connections, so do not wait for them forever
  await Promise.race([pool?.end(), sleep(2000, null, { ref: false })]);
  await onServer(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
});

export async function startApp() {
  await onServer(`CREATE DATABASE ${TEST_DB} TEMPLATE template0`);

  // Read by db.js, dates.js, auth.js and index.js, so these must be set before the imports below
  process.env.DB_NAME = TEST_DB;
  process.env.PORT = '0'; // any free port
  process.env.JWT_SECRET = 'secret-for-tests-only';
  process.env.HOSPITAL_TIME_ZONE = 'Asia/Kolkata';
  console.log = () => {}; // hide the server's progress messages

  pool = (await import('../db.js')).default;

  // The same files, in the same order, as the setup steps in the README
  for (const file of ['schema.sql', 'seed_full.sql', 'backend/migrations/icd11_tables.sql']) {
    await db.query(readSql(file));
  }

  const index = await import('../index.js');
  server = index.server;
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;

  // Sends a request and returns { status, body }. A frozen server fails the test after 20 seconds.
  async function request(method, path, { token, body, headers } = {}) {
    const res = await fetch(base + path, {
      method,
      signal: AbortSignal.timeout(20000),
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  const login = (code, password = 'password123') =>
    request('POST', '/auth/login', { body: { provider_code: code, password } });

  // Logs in and returns a user whose get/post/... calls carry their token
  async function as(code, password) {
    const { status, body } = await login(code, password);
    if (status !== 200) throw new Error(`Login as ${code} failed: ${body?.error}`);
    const { token } = body;
    return {
      ...body.user,
      token,
      get:   (path)       => request('GET',   path, { token }),
      post:  (path, data) => request('POST',  path, { token, body: data }),
      put:   (path, data) => request('PUT',   path, { token, body: data }),
      patch: (path, data) => request('PATCH', path, { token, body: data }),
    };
  }

  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  // First column of the first row
  const value = async (sql, params) => Object.values((await rows(sql, params))[0] || {})[0];

  return { app: index.default, request, login, as, rows, value };
}

export const newPatient = (changes) => ({
  first_name: 'Test', last_name: 'Person', dob: '1990-01-01', gender: 'other', phone: '9000000000',
  address: { line1: '1 Test Road', city: 'Pune', state: 'MH', pincode: '411001' },
  ...changes,
});

// Runs an action many times at the same moment and returns the results
export const atOnce = (count, action) => Promise.all(Array.from({ length: count }, (_, i) => action(i)));

export const statuses = (results) => results.map(r => r.status).sort();
