// The data context of one request (or one background job), shared by lib/store.js and
// lib/sessions.js: which workspace the request works in, the stores loaded for it and the chat or
// call sessions it holds. Each request gets its own context through AsyncLocalStorage, because on
// Vercel many requests can run in the same instance at once.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
const { AsyncLocalStorage } = require('node:async_hooks');

/** @type {AsyncLocalStorage<StoreRequestContext>} */
const als = new AsyncLocalStorage();
/** Every store the app created (lib/store.js createStore), loaded for each request. */
/** @type {Store<object>[]} */
const stores = [];

/**
 * A fresh, empty context.
 * @param {string | null} [workspace]  the signed-in member's user id, or null for the shared demo data
 * @returns {StoreRequestContext}
 */
function newContext(workspace = null) {
  return { workspace, stores: new Map(), sessions: new Map(), sessionDeletes: new Map() };
}

/** The current request's context. Throws outside a request (a route without dataMiddleware). */
function context() {
  const ctx = als.getStore();
  if (!ctx)
    throw new Error('No request context. Add app.use(dataMiddleware()) before the routes, or use runInBackground().');
  return ctx;
}

/**
 * The key a saved row is filed under (the `app` column of aip_items and aip_sessions): the plain
 * name for the shared demo data, or "<name>:user:<user id>" for one member's own workspace.
 * Every read and write of a member's rows goes through this key, so one account can never load or
 * change another account's rows.
 * @param {string} name  a store name or an app id
 * @param {string | null | undefined} workspace
 */
const workspaceKey = (name, workspace) => (workspace ? `${name}:user:${workspace}` : name);

// Keys starting with "_" are working values (e.g. a search index) and are never saved.
/** @param {string} k @param {unknown} v */
const replacer = (k, v) => (k && k[0] === '_' ? undefined : v);
/** @param {unknown} v @returns {string} */
const ser = (v) => JSON.stringify(v, replacer);
/** @param {unknown} v @returns {unknown} */
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

module.exports = { als, stores, newContext, context, workspaceKey, ser, clone };
