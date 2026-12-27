// Owner-only views (owner panel, lead board). They are open in the public demo, which only holds
// fictional data. Set ADMIN_KEY on the server to lock them: each request must then carry the key in
// an X-Owner-Key header, which the page sends after the owner types the key once (public/owner-key.js).
// The key is not read from the address (?key=...): a key in a URL ends up in server logs, browser
// history and Referer headers. Old ?key= bookmarks still work because the page moves the key into
// the header and out of the address bar.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
const crypto = require('node:crypto');

const HEADER = 'x-owner-key';

/** @param {string} value */
const digest = (value) => crypto.createHash('sha256').update(value).digest();

/**
 * True when the request may see owner-only data: no ADMIN_KEY is set, or the X-Owner-Key header
 * matches it (compared in constant time).
 * @param {{ get(name: string): string | undefined }} req  an Express request
 * @param {string | undefined} [adminKey]  defaults to process.env.ADMIN_KEY
 */
function ownerKeyOk(req, adminKey = process.env.ADMIN_KEY) {
  if (!adminKey) return true;
  const given = req.get(HEADER) || '';
  return crypto.timingSafeEqual(digest(given), digest(adminKey));
}

/**
 * Express middleware: answers 401 unless ownerKeyOk(req).
 * @param {{ get(name: string): string | undefined }} req  an Express request
 * @param {{ status(code: number): { json(body: unknown): unknown } }} res  an Express response
 * @param {() => void} next
 */
function requireOwner(req, res, next) {
  if (ownerKeyOk(req)) return next();
  res.status(401).json({ error: 'Admin key required.' });
}

module.exports = { HEADER, ownerKeyOk, requireOwner };
