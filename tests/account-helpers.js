// Sign-in helpers for the smoke tests: request headers for the owner, the demo account or a member
// of a running app (lib/account-routes.js). Each app instance the tests start has
// OWNER_EMAILS=owner@smoke.example, so that account is the owner.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/tests and `npm run sync` copies it).
const OWNER_EMAIL = 'owner@smoke.example';

/** @type {Map<string, string>} */
const tokens = new Map();

/**
 * @param {number} port
 * @param {string} path
 * @param {unknown} body
 */
async function post(port, path, body) {
  const r = await fetch(`http://127.0.0.1:${port}/api/account${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: /** @type {{ token?: string, error?: string }} */ (await r.json()) };
}

/**
 * A session token for `who` on the app at `port`: 'owner', 'demo', or a member's email (their
 * account is created the first time, password "<email>-pass").
 * @param {number} port
 * @param {string} [who]
 */
async function tokenFor(port, who = 'owner') {
  const key = `${port}|${who}`;
  const held = tokens.get(key);
  if (held) return held;
  let out;
  if (who === 'demo') out = await post(port, '/demo', {});
  else {
    const email = who === 'owner' ? OWNER_EMAIL : who;
    const details = { email, password: `${email}-pass` };
    out = await post(port, '/signin', details);
    if (out.status === 401) out = await post(port, '/signup', details);
  }
  if (!out.data.token) throw new Error(`could not sign in as ${who} on ${port}: ${out.status} ${out.data.error}`);
  tokens.set(key, out.data.token);
  return out.data.token;
}

/**
 * Request options with the account's sign-in header, for req(port, path, opts).
 * @param {number} port
 * @param {string} [who]
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string> }} [extra]
 */
async function as(port, who = 'owner', extra = {}) {
  return { ...extra, headers: { ...(extra.headers || {}), authorization: `Bearer ${await tokenFor(port, who)}` } };
}

/** Request options signed in as the owner. @param {number} port @param {{ method?: string, body?: unknown }} [extra] */
const asOwner = (port, extra) => as(port, 'owner', extra);

module.exports = { OWNER_EMAIL, tokenFor, as, asOwner };
