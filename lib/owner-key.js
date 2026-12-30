// The owner key: an optional ADMIN_KEY set on the server, typed once by the owner on the page and
// sent in an X-Owner-Key header (public/owner-key.js). Owner sign-in (lib/owner-access.js) is the
// main way into owner-only views; the key keeps working as a fallback, so nothing set up with it breaks.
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
 * True when no ADMIN_KEY is set, or the X-Owner-Key header matches it (compared in constant time).
 * @param {{ get(name: string): string | undefined }} req  an Express request
 * @param {string | undefined} [adminKey]  defaults to process.env.ADMIN_KEY
 */
function ownerKeyOk(req, adminKey = process.env.ADMIN_KEY) {
  if (!adminKey) return true;
  const given = req.get(HEADER) || '';
  return crypto.timingSafeEqual(digest(given), digest(adminKey));
}

/**
 * True when ADMIN_KEY is set and the request carries it.
 * @param {{ get(name: string): string | undefined }} req  an Express request
 * @param {string | undefined} [adminKey]  defaults to process.env.ADMIN_KEY
 */
const hasOwnerKey = (req, adminKey = process.env.ADMIN_KEY) =>
  Boolean(adminKey) && Boolean(req.get(HEADER)) && ownerKeyOk(req, adminKey);

module.exports = { HEADER, ownerKeyOk, hasOwnerKey };
