// Unit tests for the page side of accounts (public/account.js), run in a tiny stand-in for a
// browser tab: the session token goes only to this site's own API, never to another website, and a
// session the server says has ended is forgotten. No network and no database needed.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/tests and `npm run sync` copies it).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/**
 * Loads public/account.js with a saved token and a fake fetch that records each request.
 * @param {string} token
 * @param {(url: string) => Record<string, string>} [responseHeaders]
 */
function loadPage(token, responseHeaders = () => ({})) {
  /** @type {Map<string, string>} */
  const storage = new Map(token ? [['aip-account', token]] : []);
  /** @type {{ url: string, auth: string | null }[]} */
  const sent = [];
  const store = {
    getItem: (/** @type {string} */ k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => storage.set(k, String(v)),
    removeItem: (/** @type {string} */ k) => storage.delete(k),
  };
  /** @param {RequestInfo | URL} input @param {RequestInit} [init] */
  const fakeFetch = async (input, init) => {
    const u = String(input);
    sent.push({ url: u, auth: new Headers(init && init.headers).get('authorization') });
    const body = u.endsWith('/api/account/me') ? { account: { email: 'a@b.co', name: 'A', role: 'member' } } : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json', ...responseHeaders(u) },
    });
  };
  /** @type {{ [name: string]: any }} */
  const win = {
    location: { href: 'https://taje-docs-chat.vercel.app/', origin: 'https://taje-docs-chat.vercel.app' },
    localStorage: store,
    sessionStorage: store,
    fetch: fakeFetch,
    document: {
      currentScript: { dataset: { mode: 'minimal' } },
      readyState: 'complete',
      querySelector: () => null,
      addEventListener: () => {},
    },
    Headers,
    Request,
    Response,
    URL,
    AbortSignal,
    setTimeout,
  };
  win.window = win;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'account.js'), 'utf8'), win);
  return { win, sent, storage };
}

test('page: the token goes on this site’s own API calls only', async () => {
  const { win, sent } = loadPage('tok_abcdefghijklmnopqrstuvwxyz');
  await win.aipAccount.ready;
  await win.fetch('/api/documents');
  await win.fetch('https://taje-docs-chat.vercel.app/api/ask', { method: 'POST', headers: { 'x-a': '1' } });
  await win.fetch('https://example.com/collect');
  const auth = Object.fromEntries(sent.map((s) => [s.url, s.auth]));
  assert.equal(auth['/api/account/me'], 'Bearer tok_abcdefghijklmnopqrstuvwxyz');
  assert.equal(auth['/api/documents'], 'Bearer tok_abcdefghijklmnopqrstuvwxyz');
  assert.equal(auth['https://taje-docs-chat.vercel.app/api/ask'], 'Bearer tok_abcdefghijklmnopqrstuvwxyz');
  assert.equal(auth['https://example.com/collect'], null, 'never sent to another website');
  assert.equal(win.aipAccount.account.email, 'a@b.co');
});

test('page: signed out sends no token at all', async () => {
  const { win, sent } = loadPage('');
  assert.equal(await win.aipAccount.ready, null);
  await win.fetch('/api/documents');
  assert.deepEqual(
    sent.map((s) => s.auth),
    [null],
  );
});

test('page: a session the server has ended is forgotten', async () => {
  /** @param {string} u @returns {Record<string, string>} */
  const ended = (u) => (u.includes('/api/documents') ? { 'x-account': 'signed-out' } : {});
  const { win, storage } = loadPage('tok_old_old_old_old_old_old_old', ended);
  await win.aipAccount.ready;
  await win.fetch('/api/documents');
  assert.equal(storage.get('aip-account'), undefined);
  assert.equal(win.aipAccount.account, null);
});
