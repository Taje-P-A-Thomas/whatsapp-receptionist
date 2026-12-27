// Unit tests for the database TLS settings (lib/db.js) and the owner key (lib/owner-key.js and
// public/owner-key.js). No network and no database needed.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/tests and `npm run sync` copies it).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { poolConfig } = require('../lib/db');
const { ownerKeyOk, requireOwner } = require('../lib/owner-key');

test('a hosted database (Neon) connects with its certificate checked', () => {
  const cfg = poolConfig('postgres://u:p@ep-cool-name-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require');
  assert.deepEqual(cfg.ssl, { rejectUnauthorized: true });
  assert.ok(!/sslmode/.test(cfg.connectionString), 'sslmode is taken out so it cannot override the check');
  assert.match(cfg.connectionString, /^postgres:\/\/u:p@ep-cool-name-pooler\.us-east-1\.aws\.neon\.tech\/neondb$/);
});

test('other URL settings are kept and a URL without sslmode is used as written', () => {
  const withMore = poolConfig('postgres://u:p@db.example.com/app?sslmode=verify-full&channel_binding=require');
  assert.equal(withMore.connectionString, 'postgres://u:p@db.example.com/app?channel_binding=require');
  assert.deepEqual(withMore.ssl, { rejectUnauthorized: true });
  const plain = poolConfig('postgres://u:p@db.example.com:5432/app');
  assert.equal(plain.connectionString, 'postgres://u:p@db.example.com:5432/app');
  assert.deepEqual(plain.ssl, { rejectUnauthorized: true });
});

test('local test databases and sslmode=disable connect without TLS', () => {
  for (const url of [
    'postgres://postgres:postgres@localhost:5432/aip_test',
    'postgres://aip:aip@127.0.0.1/aip_test',
    'postgres://u:p@db.internal:5432/app?sslmode=disable',
  ]) {
    const cfg = poolConfig(url);
    assert.equal(cfg.ssl, false, url);
    assert.equal(cfg.connectionString, url);
  }
});

/** @param {Record<string, string>} [headers] */
const fakeReq = (headers = {}) => ({ get: (/** @type {string} */ name) => headers[name.toLowerCase()] });

test('owner key: open when ADMIN_KEY is not set, header required when it is', () => {
  assert.equal(ownerKeyOk(fakeReq(), ''), true);
  assert.equal(ownerKeyOk(fakeReq(), undefined), true);
  assert.equal(ownerKeyOk(fakeReq(), 'secret'), false);
  assert.equal(ownerKeyOk(fakeReq({ 'x-owner-key': 'wrong' }), 'secret'), false);
  assert.equal(ownerKeyOk(fakeReq({ 'x-owner-key': 'secre' }), 'secret'), false);
  assert.equal(ownerKeyOk(fakeReq({ 'x-owner-key': 'secret' }), 'secret'), true);
});

test('requireOwner answers 401 without the key and passes with it', () => {
  const saved = process.env.ADMIN_KEY;
  process.env.ADMIN_KEY = 'secret';
  try {
    let status = 0;
    /** @type {unknown} */
    let body = null;
    let passed = false;
    const res = {
      /** @param {number} code */
      status(code) {
        status = code;
        return this;
      },
      /** @param {unknown} b */
      json(b) {
        body = b;
      },
    };
    requireOwner(fakeReq({}), res, () => (passed = true));
    assert.equal(status, 401);
    assert.deepEqual(body, { error: 'Admin key required.' });
    assert.equal(passed, false);
    requireOwner(fakeReq({ 'x-owner-key': 'secret' }), res, () => (passed = true));
    assert.equal(passed, true);
  } finally {
    if (saved === undefined) delete process.env.ADMIN_KEY;
    else process.env.ADMIN_KEY = saved;
  }
});

// Runs public/owner-key.js in a tiny stand-in for a browser tab.
/** @param {string} search */
function loadPage(search) {
  /** @type {Map<string, string>} */
  const storage = new Map();
  /** @type {string[]} */
  const replaced = [];
  /** @type {{ [name: string]: unknown }} */
  const win = {
    location: { pathname: '/leads.html', search, hash: '#top' },
    history: {
      state: null,
      replaceState: (/** @type {unknown} */ _s, /** @type {string} */ _t, /** @type {string} */ u) => replaced.push(u),
    },
    sessionStorage: {
      getItem: (/** @type {string} */ k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => storage.set(k, String(v)),
      removeItem: (/** @type {string} */ k) => storage.delete(k),
    },
    URLSearchParams,
  };
  win.window = win;
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'owner-key.js'), 'utf8');
  vm.runInNewContext(code, win);
  // public/owner-key.js sets window.ownerKey.
  return { ownerKey: /** @type {typeof ownerKey} */ (win.ownerKey), replaced };
}

test('page: an old ?key= bookmark is saved for the tab and taken out of the address bar', () => {
  const { ownerKey, replaced } = loadPage('?key=s3cret&tab=calls');
  assert.equal(ownerKey.get(), 's3cret');
  assert.deepEqual([...replaced], ['/leads.html?tab=calls#top']);
  assert.deepEqual(
    { ...ownerKey.headers({ 'content-type': 'application/json' }) },
    {
      'content-type': 'application/json',
      'X-Owner-Key': 's3cret',
    },
  );
});

test('page: with no key saved, no header is sent and the address is left alone', () => {
  const { ownerKey, replaced } = loadPage('');
  assert.equal(ownerKey.get(), '');
  assert.deepEqual({ ...ownerKey.headers() }, {});
  assert.deepEqual([...replaced], []);
  ownerKey.set('typed-once');
  assert.deepEqual({ ...ownerKey.headers() }, { 'X-Owner-Key': 'typed-once' });
});
