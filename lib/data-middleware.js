// Loads an app's saved data before each request and saves what changed just before the response
// goes out (dataMiddleware), and runs work after a response with its own data (runInBackground).
// lib/store.js defines the stores and re-exports these, so apps keep requiring './lib/store'.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
const { tx, ready } = require('./db');
const { als, newContext, stores } = require('./context');
const { commitSessions } = require('./sessions');

/** @type {Partial<typeof import('@vercel/functions')>} */
let vercel = {};
try {
  vercel = require('@vercel/functions');
} catch {
  /* not installed: fine outside Vercel */
}

/** @param {StoreRequestContext} ctx */
async function loadAll(ctx) {
  await ready();
  await Promise.all(stores.map((s) => s.load(ctx)));
}

/** @param {StoreRequestContext} ctx */
async function commitAll(ctx) {
  const dirty = ctx.sessions.size || ctx.sessionDeletes.size || ctx.stores.size;
  if (!dirty) return;
  await tx(async (c) => {
    for (const s of ctx.stores.values()) await s.store.commit(s, c);
    await commitSessions(ctx, c);
  });
}

/**
 * Express middleware: load this app's data before the route, save changes before the response is sent.
 * A signed-in member's request works in their own workspace (req.account, set by lib/accounts.js's
 * accountMiddleware, which must come first).
 * @param {{ skip?: (req: ApiRequest) => boolean }} [opts]
 * @returns {(req: ApiRequest, res: ApiResponse, next: ApiNext) => void}
 */
function dataMiddleware({ skip = (req) => req.path === '/health' } = {}) {
  return (req, res, next) => {
    if (skip(req)) return next();
    const ctx = newContext(req.account?.workspace || null);
    als.run(ctx, () => {
      loadAll(ctx).then(() => {
        const end = res.end;
        let ending = false;
        /** @type {(...args: unknown[]) => ApiResponse} */
        const endWith = (...args) => /** @type {ApiResponse} */ (Reflect.apply(end, res, args));
        res.end = /** @type {ApiResponse['end']} */ (
          function patchedEnd(/** @type {unknown[]} */ ...args) {
            if (ending) return endWith(...args);
            ending = true;
            commitAll(ctx).then(
              () => endWith(...args),
              (/** @type {Error} */ err) => {
                console.error('[db] save failed:', err.message);
                if (res.headersSent) return endWith(...args);
                res.statusCode = 500;
                res.removeHeader('content-length');
                res.setHeader('content-type', 'application/json; charset=utf-8');
                return endWith(JSON.stringify({ error: 'Could not save your changes. Please try again.' }));
              },
            );
            return res;
          }
        );
        next();
      }, next);
    });
  };
}

/**
 * Run work after the response with its own data context. On Vercel the function stays alive until it ends.
 * The work uses the same workspace as the request that started it, unless opts.workspace says
 * otherwise (null = the shared demo data), e.g. for a phone call a member started.
 * @param {() => Promise<unknown> | unknown} fn
 * @param {{ workspace?: string | null }} [opts]
 * @returns {Promise<void>}
 */
function runInBackground(fn, opts = {}) {
  const workspace = opts.workspace !== undefined ? opts.workspace : als.getStore()?.workspace || null;
  const p = (async () => {
    const ctx = newContext(workspace);
    await als.run(ctx, async () => {
      await loadAll(ctx);
      await fn();
    });
    await commitAll(ctx);
  })().catch((/** @type {Error} */ e) => console.error('[background]', e.message));
  keepAlive(p);
  return p;
}

/**
 * Tell Vercel to keep the function running until this promise settles. Harmless elsewhere.
 * @template {Promise<unknown>} P
 * @param {P} promise
 * @returns {P}
 */
function keepAlive(promise) {
  if (typeof vercel.waitUntil === 'function') {
    try {
      vercel.waitUntil(promise);
    } catch {
      /* no request context */
    }
  }
  return promise;
}

module.exports = { dataMiddleware, runInBackground, keepAlive };
