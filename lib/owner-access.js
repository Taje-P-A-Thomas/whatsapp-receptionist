// Who may open the owner-only views (owner panel, lead board, call notes, dashboard tools).
// - The owner: an account whose email is in OWNER_EMAILS (or ADMIN_EMAILS), or a request with the
//   ADMIN_KEY in its X-Owner-Key header (lib/owner-key.js, kept as a fallback). Sees and changes the
//   shared demo data.
// - A member: sees and changes the owner view of their own workspace (their own bookings, leads...).
// - The demo account: sees the shared demo data's owner view, but can't change it.
// - Signed out: 401 with code "sign_in", so the page can offer the sign-in (or the owner key).
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
const { hasOwnerKey } = require('./owner-key');

const DEMO_READ_ONLY =
  'The demo account can look around the owner view but not change it. Create a free account to try this with your own data.';

/**
 * @param {ApiRequest} req
 * @returns {OwnerAccess | null}
 */
function ownerAccess(req) {
  if (hasOwnerKey(req)) return 'owner';
  const a = req.account;
  if (!a) return null;
  return a.role;
}

/**
 * Express middleware for owner-only reads: answers 401 when signed out, else sets req.ownerAccess.
 * @param {ApiRequest} req
 * @param {ApiResponse} res
 * @param {ApiNext} next
 */
function requireOwner(req, res, next) {
  const access = ownerAccess(req);
  if (!access) {
    const wrongKey = Boolean(process.env.ADMIN_KEY && req.get('x-owner-key'));
    res.status(401).json({
      error: wrongKey ? 'That owner key did not work.' : 'Sign in to see the owner view. The demo account works too.',
      code: wrongKey ? 'bad_owner_key' : 'sign_in',
    });
    return;
  }
  req.ownerAccess = access;
  next();
}

/**
 * Express middleware for owner-only changes: like requireOwner, and 403 for the demo account.
 * @param {ApiRequest} req
 * @param {ApiResponse} res
 * @param {ApiNext} next
 */
function requireOwnerChange(req, res, next) {
  requireOwner(req, res, () => {
    if (req.ownerAccess === 'demo') {
      res.status(403).json({ error: DEMO_READ_ONLY, code: 'demo_read_only' });
      return;
    }
    next();
  });
}

module.exports = { ownerAccess, requireOwner, requireOwnerChange, DEMO_READ_ONLY };
