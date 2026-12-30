// Tests for accounts (lib/accounts.js, lib/account-routes.js) and per-account workspaces
// (lib/store.js): passwords, sessions, the demo and owner accounts, sign-in limits, and that one
// account can never read or change another account's saved work.
// Needs Postgres: TEST_DATABASE_URL=postgres://user:pass@localhost:5432/aip_test npm test
// (skipped without it). It works in its own schema (aip_accounts_test), so it can run next to the
// smoke test, which empties the main tables.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/tests and `npm run sync` copies it).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const pg = require('pg');

const BASE_URL = process.env.TEST_DATABASE_URL || '';
const SCHEMA = 'aip_accounts_test';
const skip = BASE_URL ? false : 'TEST_DATABASE_URL is not set (needs a Postgres database)';
const APP = 'accounts-test';

/** @type {import('node:http').Server | null} */
let server = null;
let base = '';

/**
 * One request to the test app.
 * @param {string} p
 * @param {{ method?: string, body?: unknown, token?: string, headers?: Record<string, string> }} [opts]
 * @returns {Promise<{ status: number, data: any, headers: Headers }>}
 */
async function call(p, { method = 'GET', body, token, headers = {} } = {}) {
  // Each request comes from its own address unless a test sets one, so only the limit test hits the limit.
  /** @type {Record<string, string>} */
  const h = { 'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 250) + 1}`, ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (token) h.authorization = `Bearer ${token}`;
  const r = await fetch(`${base}${p}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json(), headers: r.headers };
}

before(async () => {
  if (!BASE_URL) return;
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA};`);
  await admin.end();
  const url = new URL(BASE_URL);
  url.searchParams.set('options', `-c search_path=${SCHEMA}`);
  process.env.DATABASE_URL = url.toString();
  process.env.OWNER_EMAILS = 'Owner@Example.com';
  process.env.SIGN_IN_LIMIT_MAX = '6';

  const express = require('express');
  const { createStore, dataMiddleware } = require('../lib/store');
  const { accountMiddleware, accountRoutes } = require('../lib/account-routes');
  const { requireOwner, requireOwnerChange } = require('../lib/owner-access');
  const { errorHandler } = require('../lib/claude');
  /** @type {Store<{ notes: { id: string, text: string }[], settings: { theme: string } }>} */
  const db = createStore('test-notes', { notes: [], settings: { theme: 'light' } }, { perAccount: true });

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(accountMiddleware(APP));
  app.use('/api/account', accountRoutes(APP));
  app.use(dataMiddleware());
  app.get('/notes', (req, res) => res.json({ notes: db.data.notes, theme: db.data.settings.theme }));
  app.post('/notes', (req, res) => {
    const note = db.push('notes', { id: String(req.body.id), text: String(req.body.text) }, 3);
    db.data.settings.theme = 'dark';
    res.status(201).json({ note });
  });
  app.delete('/notes/:id', (req, res) => {
    const i = db.data.notes.findIndex((n) => n.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'Not found.' });
    db.data.notes.splice(i, 1);
    return res.json({ ok: true });
  });
  app.get('/owner', requireOwner, (req, res) => res.json({ access: req.ownerAccess, notes: db.data.notes.length }));
  app.post('/owner', requireOwnerChange, (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve(null));
  });
  const addr = /** @type {import('node:net').AddressInfo} */ (
    /** @type {import('node:http').Server} */ (server).address()
  );
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) await new Promise((r) => /** @type {import('node:http').Server} */ (server).close(r));
  if (BASE_URL) {
    const { getPool } = require('../lib/db');
    await getPool().end();
  }
});

test('passwords are salted scrypt hashes, checked in constant time', { skip: false }, async () => {
  const { hashPassword, verifyPassword } = require('../lib/accounts');
  const a = await hashPassword('correct horse');
  const b = await hashPassword('correct horse');
  assert.match(a, /^scrypt\$16384\$8\$1\$[\w+/=]+\$[\w+/=]+$/);
  assert.notEqual(a, b, 'each hash has its own salt');
  assert.equal(await verifyPassword('correct horse', a), true);
  assert.equal(await verifyPassword('correct horsf', a), false);
  assert.equal(await verifyPassword('anything', 'demo:no-password'), false);
});

test('sign-up checks the details and refuses a second account for the same email', { skip }, async () => {
  assert.equal(
    (await call('/api/account/signup', { method: 'POST', body: { email: 'nope', password: 'longenough' } })).status,
    400,
  );
  const short = await call('/api/account/signup', {
    method: 'POST',
    body: { email: 'a@example.com', password: 'short' },
  });
  assert.equal(short.status, 400);
  assert.match(short.data.error, /at least 8/);
  const ok = await call('/api/account/signup', {
    method: 'POST',
    body: { email: 'Ana@Example.com', password: 'ana-password', name: '  Ana  Brown ' },
  });
  assert.equal(ok.status, 201);
  assert.match(ok.data.token, /^[\w-]{43}$/);
  assert.deepEqual(
    { ...ok.data.account, createdAt: 'x' },
    { email: 'ana@example.com', name: 'Ana Brown', role: 'member', ownWorkspace: true, createdAt: 'x' },
  );
  assert.equal(ok.data.account.id, undefined, 'the user id stays on the server');
  const again = await call('/api/account/signup', {
    method: 'POST',
    body: { email: 'ana@example.com', password: 'other-pass' },
  });
  assert.equal(again.status, 409);
});

test('sign-in: right password signs in, wrong password and unknown email get the same answer', { skip }, async () => {
  await call('/api/account/signup', { method: 'POST', body: { email: 'ben@example.com', password: 'ben-password' } });
  const wrong = await call('/api/account/signin', {
    method: 'POST',
    body: { email: 'ben@example.com', password: 'nope-nope' },
  });
  const unknown = await call('/api/account/signin', {
    method: 'POST',
    body: { email: 'who@example.com', password: 'nope-nope' },
  });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.data.error, unknown.data.error);
  const ok = await call('/api/account/signin', {
    method: 'POST',
    body: { email: 'BEN@example.com', password: 'ben-password' },
  });
  assert.equal(ok.status, 200);
  const me = await call('/api/account/me', { token: ok.data.token });
  assert.equal(me.data.account.email, 'ben@example.com');
});

test('sessions: only the token hash is stored, sign-out and expiry end them', { skip }, async () => {
  const { data } = await call('/api/account/signin', {
    method: 'POST',
    body: { email: 'ben@example.com', password: 'ben-password' },
  });
  const { tokenHash } = require('../lib/accounts');
  const { query } = require('../lib/db');
  const rows = (await query('SELECT token_hash FROM aip_auth_sessions')).rows.map((r) => r.token_hash);
  assert.ok(rows.includes(tokenHash(data.token)));
  assert.ok(!rows.includes(data.token), 'the token itself is never saved');
  await call('/api/account/signout', { method: 'POST', token: data.token });
  const after = await call('/api/account/me', { token: data.token });
  assert.equal(after.data.account, null);
  assert.equal(after.headers.get('x-account'), 'signed-out');

  const second = await call('/api/account/signin', {
    method: 'POST',
    body: { email: 'ben@example.com', password: 'ben-password' },
  });
  await query("UPDATE aip_auth_sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = $1", [
    tokenHash(second.data.token),
  ]);
  assert.equal((await call('/api/account/me', { token: second.data.token })).data.account, null);
});

test('the demo account and owner emails use the shared data; members get their own workspace', { skip }, async () => {
  const demo = await call('/api/account/demo', { method: 'POST' });
  assert.equal(demo.data.account.role, 'demo');
  assert.equal(demo.data.account.ownWorkspace, false);
  assert.equal((await call('/api/account/demo', { method: 'POST' })).status, 200, 'the same demo user again');
  const demoLogin = await call('/api/account/signin', {
    method: 'POST',
    body: { email: `visitor@${APP}.demo`, password: 'demo:no-password' },
  });
  assert.equal(demoLogin.status, 401, 'nobody can sign in to the demo with a password');
  const owner = await call('/api/account/signup', {
    method: 'POST',
    body: { email: 'owner@example.com', password: 'owner-password' },
  });
  assert.equal(owner.data.account.role, 'owner');
  assert.equal(owner.data.account.ownWorkspace, false);
});

test('workspaces: each member sees only their own notes, signed-out visitors the shared ones', { skip }, async () => {
  const a = (
    await call('/api/account/signup', { method: 'POST', body: { email: 'w1@example.com', password: 'w1-password' } })
  ).data.token;
  const b = (
    await call('/api/account/signup', { method: 'POST', body: { email: 'w2@example.com', password: 'w2-password' } })
  ).data.token;
  const demo = (await call('/api/account/demo', { method: 'POST' })).data.token;
  await call('/notes', { method: 'POST', token: a, body: { id: 'n1', text: 'A private' } });
  await call('/notes', { method: 'POST', body: { id: 'n2', text: 'shared' } });
  await call('/notes', { method: 'POST', token: b, body: { id: 'n1', text: 'B private, same id' } });

  assert.deepEqual((await call('/notes', { token: a })).data.notes, [{ id: 'n1', text: 'A private' }]);
  assert.deepEqual((await call('/notes', { token: b })).data.notes, [{ id: 'n1', text: 'B private, same id' }]);
  assert.deepEqual((await call('/notes')).data.notes, [{ id: 'n2', text: 'shared' }]);
  assert.deepEqual((await call('/notes', { token: demo })).data.notes, [{ id: 'n2', text: 'shared' }]);
  assert.equal((await call('/notes', { token: a })).data.theme, 'dark', 'values are per workspace too');

  // B can't delete A's note, even knowing its id: B's request only ever touches B's rows.
  assert.equal((await call('/notes/n2', { method: 'DELETE', token: b })).status, 404);
  assert.equal((await call('/notes/n1', { method: 'DELETE', token: b })).status, 200);
  assert.equal((await call('/notes', { token: a })).data.notes.length, 1, "A's note is untouched");
  assert.equal((await call('/notes', { token: b })).data.notes.length, 0);
});

test('workspace lists keep their size limit', { skip }, async () => {
  const t = (
    await call('/api/account/signup', { method: 'POST', body: { email: 'cap@example.com', password: 'cap-password' } })
  ).data.token;
  for (const id of ['1', '2', '3', '4', '5'])
    await call('/notes', { method: 'POST', token: t, body: { id, text: id } });
  assert.deepEqual(
    (await call('/notes', { token: t })).data.notes.map((/** @type {{ id: string }} */ n) => n.id),
    ['5', '4', '3'],
  );
});

test('owner views: sign-in needed; the demo may look but not change', { skip }, async () => {
  assert.equal((await call('/owner')).data.code, 'sign_in');
  const demo = (await call('/api/account/demo', { method: 'POST' })).data.token;
  assert.equal((await call('/owner', { token: demo })).data.access, 'demo');
  assert.equal((await call('/owner', { method: 'POST', token: demo })).status, 403);
  const owner = (
    await call('/api/account/signin', {
      method: 'POST',
      body: { email: 'owner@example.com', password: 'owner-password' },
    })
  ).data.token;
  assert.equal((await call('/owner', { method: 'POST', token: owner })).status, 200);
  const members = await call('/api/account/members', { token: owner });
  assert.ok(members.data.members >= 4);
  assert.ok(members.data.recent.some((/** @type {{ email: string }} */ r) => r.email === 'w1@example.com'));
  const demoView = await call('/api/account/members', { token: demo });
  assert.deepEqual(demoView.data.recent, [], 'the demo sees counts, not emails');
  const member = (
    await call('/api/account/signin', {
      method: 'POST',
      body: { email: 'w1@example.com', password: 'w1-password' },
    })
  ).data.token;
  assert.equal((await call('/api/account/members', { token: member })).status, 403);
});

test('deleting an account needs the password and removes its saved work', { skip }, async () => {
  const t = (
    await call('/api/account/signup', { method: 'POST', body: { email: 'del@example.com', password: 'del-password' } })
  ).data.token;
  await call('/notes', { method: 'POST', token: t, body: { id: 'gone', text: 'bye' } });
  assert.equal(
    (await call('/api/account', { method: 'DELETE', token: t, body: { password: 'wrong-pass' } })).status,
    401,
  );
  assert.equal(
    (await call('/api/account', { method: 'DELETE', token: t, body: { password: 'del-password' } })).status,
    200,
  );
  const { query } = require('../lib/db');
  const left = await query(
    "SELECT count(*)::int AS n FROM aip_items WHERE app LIKE 'test-notes:user:%' AND id = 'gone'",
  );
  assert.equal(left.rows[0].n, 0);
  assert.equal((await call('/api/account/me', { token: t })).data.account, null);
  const demo = (await call('/api/account/demo', { method: 'POST' })).data.token;
  assert.equal((await call('/api/account', { method: 'DELETE', token: demo, body: { password: 'x' } })).status, 403);
});

test('sign-in attempts are limited per visitor and per email', { skip }, async () => {
  await call('/api/account/signup', {
    method: 'POST',
    body: { email: 'limit@example.com', password: 'limit-password' },
  });
  const headers = { 'x-forwarded-for': '203.0.113.9' };
  /** @type {number[]} */
  const statuses = [];
  for (let i = 0; i < 8; i += 1) {
    const r = await call('/api/account/signin', {
      method: 'POST',
      headers,
      body: { email: 'limit@example.com', password: `guess-${i}` },
    });
    statuses.push(r.status);
  }
  assert.deepEqual(statuses.slice(0, 6), [401, 401, 401, 401, 401, 401]);
  assert.equal(statuses[7], 429);
  const blocked = await call('/api/account/signin', {
    method: 'POST',
    headers: { 'x-forwarded-for': '203.0.113.10' },
    body: { email: 'limit@example.com', password: 'limit-password' },
  });
  assert.equal(blocked.status, 429, 'the per-email limit holds from another address too');
  assert.match(blocked.data.error, /Too many sign-in attempts/);
});
