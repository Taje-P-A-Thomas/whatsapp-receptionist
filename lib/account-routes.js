// The HTTP side of accounts (lib/accounts.js): who is signed in, and the /api/account routes.
//   app.use(accountMiddleware(APP_ID))            sets req.account from "Authorization: Bearer <token>"
//   app.use('/api/account', accountRoutes(APP_ID)) sign up, sign in, the demo account, sign out, me
// Put both before dataMiddleware(), so a member's request loads their own workspace.
// Sign-in, sign-up and demo attempts are limited per visitor (IP) and per email address, counted in
// Postgres (aip_hits) so the limit holds on every Vercel instance. Without a database the routes
// answer 503 and the app carries on signed out.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
const express = require('express');
const crypto = require('node:crypto');
const accounts = require('./accounts');
const { hasDatabase } = require('./db');
const { countHit } = require('./ratelimit');
const { deleteWorkspace } = require('./store');
const { ownerAccess } = require('./owner-access');

const LIMIT_WINDOW_MS = 10 * 60 * 1000;
const SIGN_IN_MAX = Number(process.env.SIGN_IN_LIMIT_MAX || 10); // per visitor and per email, per 10 minutes
const DEMO_MAX = 30;
const NO_DATABASE = 'Accounts are switched off on this copy of the app because it has no database.';

/** The bearer token in the request, or ''. @param {ApiRequest} req */
function bearer(req) {
  const m = /^Bearer\s+([\w-]{20,200})$/i.exec(req.get('authorization') || '');
  return m ? m[1] : '';
}

/**
 * The account details the browser may see.
 * @param {Account} a
 */
const publicAccount = (a) => ({
  email: a.email,
  name: a.name,
  role: a.role,
  ownWorkspace: Boolean(a.workspace),
  createdAt: a.createdAt,
});

/**
 * Sets req.account (null when signed out). A token that is unknown or expired is ignored and the
 * response says so in an X-Account: signed-out header, so the page can forget it.
 * @param {string} app  the app id (accounts are kept per app)
 * @returns {(req: ApiRequest, res: ApiResponse, next: ApiNext) => void}
 */
function accountMiddleware(app) {
  return (req, res, next) => {
    req.account = null;
    const token = bearer(req);
    if (!token || !hasDatabase()) return next();
    accounts.accountForToken(app, token).then(
      (account) => {
        req.account = account;
        if (!account) res.setHeader('X-Account', 'signed-out');
        next();
      },
      (/** @type {Error} */ e) => {
        console.warn(`[accounts] session check failed: ${e.message}`);
        next(
          Object.assign(new Error('Could not check your sign-in. Please try again.'), { status: 503, expose: true }),
        );
      },
    );
  };
}

/**
 * Counts an attempt for this visitor (and email). Throws 429 when there have been too many.
 * @param {string} app
 * @param {ApiRequest} req
 * @param {string} kind
 * @param {number} max
 * @param {string} [email]
 */
async function limitAttempts(app, req, kind, max, email) {
  const keys = [`auth|${app}|${kind}|ip|${req.ip}`];
  if (email) keys.push(`auth|${app}|${kind}|email|${crypto.createHash('sha256').update(email).digest('hex')}`);
  const counts = await Promise.all(keys.map((k) => countHit(k, LIMIT_WINDOW_MS)));
  if (counts.some((n) => n > max))
    throw Object.assign(new Error('Too many sign-in attempts. Please wait 10 minutes and try again.'), {
      status: 429,
      code: 'too_many_attempts',
      expose: true,
    });
}

/** The email in a request body (lower case), for the per-email limit. @param {ApiRequest} req */
const emailOf = (req) => (typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '');

/**
 * The /api/account routes.
 * @param {string} app  the app id
 * @returns {import('express').Router}
 */
function accountRoutes(app) {
  const router = express.Router();
  router.use(express.json({ limit: '10kb' }));
  router.use((req, res, next) => {
    if (!hasDatabase()) return res.status(503).json({ error: NO_DATABASE, code: 'no_database' });
    res.setHeader('Cache-Control', 'no-store');
    return next();
  });

  /**
   * Wraps an async route so errors reach the app's error handler.
   * @param {(req: ApiRequest, res: ApiResponse) => Promise<unknown>} fn
   * @returns {import('express').RequestHandler}
   */
  const route = (fn) => (req, res, next) => {
    fn(req, res).catch(next);
  };
  /** @param {ApiResponse} res @param {Account} account @param {number} [status] */
  const signedIn = async (res, account, status = 200) =>
    res.status(status).json({ token: await accounts.startSession(account), account: publicAccount(account) });

  router.get('/me', (req, res) => {
    res.json({ account: req.account ? publicAccount(req.account) : null, minPassword: accounts.PASSWORD_MIN });
  });
  router.post(
    '/signup',
    route(async (req, res) => {
      await limitAttempts(app, req, 'signup', SIGN_IN_MAX, emailOf(req));
      return signedIn(res, await accounts.signUp(app, req.body), 201);
    }),
  );
  router.post(
    '/signin',
    route(async (req, res) => {
      await limitAttempts(app, req, 'signin', SIGN_IN_MAX, emailOf(req));
      return signedIn(res, await accounts.signIn(app, req.body));
    }),
  );
  router.post(
    '/demo',
    route(async (req, res) => {
      await limitAttempts(app, req, 'demo', DEMO_MAX);
      return signedIn(res, await accounts.demoAccount(app));
    }),
  );
  router.post(
    '/signout',
    route(async (req, res) => {
      await accounts.endSession(bearer(req));
      return res.json({ ok: true });
    }),
  );
  router.delete(
    '/',
    route(async (req, res) => {
      if (!req.account) return res.status(401).json({ error: 'Sign in first.', code: 'sign_in' });
      await limitAttempts(app, req, 'delete', SIGN_IN_MAX);
      await accounts.deleteAccount(app, req.account, req.body?.password);
      await deleteWorkspace(req.account.id);
      return res.json({ ok: true });
    }),
  );
  // The owner's overview of who has signed up. The demo account sees the numbers only.
  router.get(
    '/members',
    route(async (req, res) => {
      const access = ownerAccess(req);
      if (access !== 'owner' && access !== 'demo')
        return res.status(403).json({ error: 'Only the app owner can see the accounts.', code: 'owner_only' });
      const summary = await accounts.memberSummary(app);
      return res.json(access === 'owner' ? summary : { ...summary, recent: [], readOnly: true });
    }),
  );
  return router;
}

module.exports = { accountMiddleware, accountRoutes, publicAccount, bearer };
