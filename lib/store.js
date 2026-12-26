// Saved data for the demo apps, kept in Postgres (Neon on Vercel).
// Source of truth lives in _shared/lib. Run `npm run sync` at the project root to copy it into every app.
//
// Each app keeps the same simple shape it always had: `db.data.bookings`, `db.push('bookings', b)`,
// `db.save()`. Behind that, every list item is its own row in one shared table (aip_items), so two
// visitors saving at the same moment don't overwrite each other. On Vercel many requests can run in
// the same instance at once, so the data for each request lives in its own context (AsyncLocalStorage):
//   app.use(dataMiddleware())   loads the app's data before each request and saves what changed
//                               just before the response goes out.
//   runInBackground(fn)         runs work after the response (e.g. a call summary) with its own context,
//                               and keeps the Vercel function alive until it's done (waitUntil).
// Settings: DATABASE_URL (Neon's pooled connection string). POSTGRES_URL also works.
// All tables start with aip_, so this can share a database with other apps.
const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');
const pg = require('pg');

const als = new AsyncLocalStorage();
const DEMO_TZ = process.env.DEMO_TIMEZONE || 'America/Jamaica';
const stores = [];
let pool = null;
let readyP = null;

let vercel = {};
try {
  vercel = require('@vercel/functions');
} catch {
  /* not installed: fine outside Vercel */
}

function dbUrl() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
}

function getPool() {
  if (pool) return pool;
  const url = dbUrl();
  if (!url) {
    const err = new Error(
      'DATABASE_URL is not set on the server. Add your Neon connection string in Vercel → Settings → Environment Variables.',
    );
    err.status = 503;
    throw err;
  }
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  pool = new pg.Pool({
    connectionString: url,
    ssl: local ? false : { rejectUnauthorized: false },
    // Serverless: a few connections per instance, idle ones let go. The first query after Neon has
    // gone to sleep can take a few seconds while it wakes.
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 20_000,
  });
  pool.on('error', (e) => console.warn(`[db] idle connection error: ${e.message}`));
  if (typeof vercel.attachDatabasePool === 'function') {
    try {
      vercel.attachDatabasePool(pool);
    } catch {
      /* older @vercel/functions */
    }
  }
  return pool;
}

const SCHEMA = `
CREATE SEQUENCE IF NOT EXISTS aip_seq;
CREATE TABLE IF NOT EXISTS aip_items (
  app        TEXT NOT NULL,
  coll       TEXT NOT NULL,
  id         TEXT NOT NULL,
  seq        BIGINT NOT NULL DEFAULT nextval('aip_seq'),
  data       JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (app, coll, id)
);
CREATE INDEX IF NOT EXISTS aip_items_order_idx ON aip_items (app, coll, seq DESC);
CREATE TABLE IF NOT EXISTS aip_sessions (
  app       TEXT NOT NULL,
  id        TEXT NOT NULL,
  data      JSONB NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (app, id)
);
CREATE INDEX IF NOT EXISTS aip_sessions_seen_idx ON aip_sessions (app, last_seen);
CREATE TABLE IF NOT EXISTS aip_hits (
  key          TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL,
  count        INT NOT NULL
);`;

/** Creates the tables once per instance (safe if several instances start together). */
function ready() {
  if (!readyP) {
    readyP = (async () => {
      const c = await getPool().connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT pg_advisory_xact_lock(hashtext('aip_schema'))");
        await c.query(SCHEMA);
        await c.query('COMMIT');
      } catch (e) {
        try {
          await c.query('ROLLBACK');
        } catch {
          /* ignore */
        }
        throw e;
      } finally {
        c.release();
      }
    })().catch((e) => {
      readyP = null;
      throw e;
    });
  }
  return readyP;
}

async function query(text, params = []) {
  await ready();
  return getPool().query(text, params);
}

async function tx(fn) {
  await ready();
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    try {
      await c.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw e;
  } finally {
    c.release();
  }
}

// Keys starting with "_" are working values (e.g. a search index) and are never saved.
const replacer = (k, v) => (k && k[0] === '_' ? undefined : v);
const ser = (v) => JSON.stringify(v, replacer);
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function newContext() {
  return { stores: new Map(), sessions: new Map(), sessionDeletes: new Map() };
}
function context() {
  const ctx = als.getStore();
  if (!ctx)
    throw new Error('No request context. Add app.use(dataMiddleware()) before the routes, or use runInBackground().');
  return ctx;
}

/**
 * A store of lists and values for one app.
 * defaults: { bookings: [], business: {...} }   arrays hold items with an `id`.
 * opts.maps: names of plain objects to save one key per row (e.g. replies keyed by review id).
 * opts.lazy: names of keyed collections that are NOT loaded with every request; use
 *            await db.getItem(coll, id), db.putItem(coll, id, value), db.deleteItem(coll, id).
 * opts.daily: names of lists that start fresh every day (demo reset at midnight, Jamaica time):
 *            items saved before today are removed, except built-in samples (`sample: true`).
 */
function createStore(name, defaults, opts = {}) {
  const maps = new Set(opts.maps || []);
  const lazy = new Set(opts.lazy || []);
  const daily = [...(opts.daily || [])];
  let lastReset = 0;
  const kinds = Object.fromEntries(
    Object.entries(defaults).map(([k, v]) => [k, Array.isArray(v) ? 'list' : maps.has(k) ? 'map' : 'value']),
  );

  function state() {
    const ctx = context();
    const s = ctx.stores.get(name);
    if (!s) throw new Error(`Store "${name}" was not loaded for this request.`);
    return s;
  }

  async function load(ctx) {
    if (daily.length && Date.now() - lastReset > 5 * 60e3) {
      lastReset = Date.now();
      await query(
        `DELETE FROM aip_items WHERE app = $1 AND coll = ANY($2)
           AND updated_at < (((now() AT TIME ZONE $3)::date)::timestamp AT TIME ZONE $3)
           AND NOT (data @> '{"sample":true}'::jsonb)`,
        [name, daily, DEMO_TZ],
      ).catch((e) => {
        lastReset = 0;
        console.error('[db] daily reset failed:', e.message);
      });
    }
    const { rows } = await query(
      'SELECT coll, id, data FROM aip_items WHERE app = $1 AND NOT (coll = ANY($2)) ORDER BY seq DESC',
      [name, [...lazy]],
    );
    const data = {};
    const snap = {};
    for (const [k, kind] of Object.entries(kinds)) {
      data[k] = kind === 'list' ? [] : kind === 'map' ? {} : clone(defaults[k]);
      snap[k] = new Map();
    }
    for (const r of rows) {
      const kind = kinds[r.coll];
      if (!kind) continue;
      if (kind === 'list') data[r.coll].push(r.data);
      else if (kind === 'map') data[r.coll][r.id] = r.data;
      else data[r.coll] = r.data;
      snap[r.coll].set(r.id, ser(r.data));
    }
    ctx.stores.set(name, { store: api, data, snap, pushed: new Set(), limits: {}, lazyOps: [] });
  }

  async function commit(s, c) {
    const ups = [];
    const updates = [];
    const deletes = [];
    for (const [coll, kind] of Object.entries(kinds)) {
      const snap = s.snap[coll];
      const cur = s.data[coll];
      if (kind === 'list') {
        if (!Array.isArray(cur)) continue;
        const seen = new Set();
        const fresh = [];
        for (const item of cur) {
          if (!item || typeof item !== 'object') continue;
          if (item.id === undefined || item.id === null) item.id = crypto.randomUUID();
          const id = String(item.id);
          if (seen.has(id)) continue;
          seen.add(id);
          const json = ser(item);
          if (s.pushed.has(`${coll}\u0000${id}`) || !snap.has(id)) fresh.push({ coll, id, data: json });
          else if (snap.get(id) !== json) updates.push({ coll, id, data: json });
        }
        for (const id of snap.keys()) if (!seen.has(id)) deletes.push({ coll, id });
        ups.push(...fresh.map((f, i) => ({ ...f, order: i })));
      } else if (kind === 'map') {
        const obj = cur && typeof cur === 'object' ? cur : {};
        for (const [id, v] of Object.entries(obj)) {
          if (v === undefined) continue;
          const json = ser(v);
          if (!snap.has(id)) ups.push({ coll, id, data: json, order: 0 });
          else if (snap.get(id) !== json) updates.push({ coll, id, data: json });
        }
        for (const id of snap.keys()) if (!(id in obj) || obj[id] === undefined) deletes.push({ coll, id });
      } else {
        const json = ser(cur);
        if (snap.get('_') !== json) ups.push({ coll, id: '_', data: json, order: 0 });
      }
    }
    if (!ups.length && !updates.length && !deletes.length && !s.lazyOps.length) return;

    if (ups.length) {
      // Newer items get higher sequence numbers, so the front of each list loads first.
      const { rows } = await c.query("SELECT nextval('aip_seq') AS v FROM generate_series(1, $1)", [ups.length]);
      const seqs = rows.map((r) => Number(r.v)).sort((a, b) => b - a);
      const ordered = [...ups].sort((a, b) => (a.coll === b.coll ? a.order - b.order : a.coll < b.coll ? -1 : 1));
      ordered.forEach((u, i) => {
        u.seq = seqs[i];
      });
      await c.query(
        `INSERT INTO aip_items (app, coll, id, seq, data)
         SELECT $1, x.coll, x.id, x.seq, x.data::jsonb FROM jsonb_to_recordset($2::jsonb) AS x(coll text, id text, seq bigint, data text)
         ON CONFLICT (app, coll, id) DO UPDATE SET data = EXCLUDED.data, seq = EXCLUDED.seq, updated_at = now()`,
        [name, JSON.stringify(ordered.map(({ coll, id, seq, data }) => ({ coll, id, seq, data })))],
      );
    }
    if (updates.length) {
      await c.query(
        `UPDATE aip_items t SET data = x.data::jsonb, updated_at = now()
         FROM jsonb_to_recordset($2::jsonb) AS x(coll text, id text, data text)
         WHERE t.app = $1 AND t.coll = x.coll AND t.id = x.id`,
        [name, JSON.stringify(updates)],
      );
    }
    if (deletes.length) {
      await c.query(
        `DELETE FROM aip_items t USING jsonb_to_recordset($2::jsonb) AS x(coll text, id text)
         WHERE t.app = $1 AND t.coll = x.coll AND t.id = x.id`,
        [name, JSON.stringify(deletes)],
      );
    }
    // Keep lists at their size limit even when two instances added items at the same time.
    for (const [coll, limit] of Object.entries(s.limits)) {
      await c.query(
        `DELETE FROM aip_items WHERE app = $1 AND coll = $2 AND seq < (
           SELECT seq FROM aip_items WHERE app = $1 AND coll = $2 ORDER BY seq DESC OFFSET $3 LIMIT 1)`,
        [name, coll, limit - 1],
      );
    }
    for (const op of s.lazyOps) await op(c);
  }

  const api = {
    name,
    load,
    commit,
    /** This request's data. Read and change it like a normal object; changes are saved at the end. */
    get data() {
      return state().data;
    },
    /** Kept for the old API: saving happens automatically at the end of the request. */
    save() {},
    /** Add to the front of a list and keep only the newest `limit` items. */
    push(listName, item, limit = 200) {
      const s = state();
      const list = s.data[listName];
      if (item.id === undefined || item.id === null) item.id = crypto.randomUUID();
      list.unshift(item);
      if (list.length > limit) list.length = limit;
      s.pushed.add(`${listName}\u0000${item.id}`);
      s.limits[listName] = Math.min(limit, s.limits[listName] || Infinity);
      return item;
    },
    /** Lazy collections: read one item now. */
    async getItem(coll, id) {
      const { rows } = await query('SELECT data FROM aip_items WHERE app = $1 AND coll = $2 AND id = $3', [
        name,
        coll,
        String(id),
      ]);
      return rows[0] ? rows[0].data : null;
    },
    /** Lazy collections: save (or replace) one item when the request finishes. */
    putItem(coll, id, value) {
      const json = ser(value);
      state().lazyOps.push((c) =>
        c.query(
          `INSERT INTO aip_items (app, coll, id, data) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (app, coll, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
          [name, coll, String(id), json],
        ),
      );
    },
    /** Lazy collections: delete one item when the request finishes. */
    deleteItem(coll, id) {
      state().lazyOps.push((c) =>
        c.query('DELETE FROM aip_items WHERE app = $1 AND coll = $2 AND id = $3', [name, coll, String(id)]),
      );
    },
  };
  stores.push(api);
  return api;
}

/**
 * Chat or call sessions for one app, one row each. Replaces the in-memory Map the apps used before,
 * so a conversation carries on whichever Vercel instance answers the next message.
 * ttlMs: sessions idle for longer are treated as gone and cleaned up now and then (null = keep).
 */
function createSessions(app, { ttlMs = 2 * 60 * 60 * 1000 } = {}) {
  const key = (id) => `${app}\u0000${id}`;
  return {
    async get(id) {
      if (!id) return null;
      const ctx = context();
      const k = key(id);
      if (ctx.sessionDeletes.has(k)) return null;
      if (ctx.sessions.has(k)) return ctx.sessions.get(k).obj;
      const ttl = ttlMs ? `AND last_seen > now() - ($3::float8 * interval '1 millisecond')` : '';
      const params = ttlMs ? [app, String(id), ttlMs] : [app, String(id)];
      const { rows } = await query(`SELECT data FROM aip_sessions WHERE app = $1 AND id = $2 ${ttl}`, params);
      if (!rows[0]) return null;
      const obj = rows[0].data;
      ctx.sessions.set(k, { app, id: String(id), obj, json: ser(obj), ttlMs });
      return obj;
    },
    set(id, obj) {
      const ctx = context();
      const k = key(id);
      ctx.sessionDeletes.delete(k);
      ctx.sessions.set(k, { app, id: String(id), obj, json: null, ttlMs });
      return obj;
    },
    delete(id) {
      if (!id) return;
      const ctx = context();
      const k = key(id);
      ctx.sessions.delete(k);
      ctx.sessionDeletes.set(k, { app, id: String(id) });
    },
    /** Removes and returns sessions idle for longer than `ms` (e.g. phone calls left open). */
    async takeIdle(ms, limit = 10) {
      const { rows } = await query(
        `DELETE FROM aip_sessions WHERE (app, id) IN (
           SELECT app, id FROM aip_sessions WHERE app = $1 AND last_seen < now() - ($2::float8 * interval '1 millisecond') LIMIT $3)
         RETURNING data`,
        [app, ms, limit],
      );
      return rows.map((r) => r.data);
    },
  };
}

async function commitSessions(ctx, c) {
  for (const s of ctx.sessions.values()) {
    const json = ser(s.obj);
    if (json === s.json) continue;
    await c.query(
      `INSERT INTO aip_sessions (app, id, data, last_seen) VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT (app, id) DO UPDATE SET data = EXCLUDED.data, last_seen = now()`,
      [s.app, s.id, json],
    );
    if (s.ttlMs && Math.random() < 0.05) {
      await c.query(
        "DELETE FROM aip_sessions WHERE app = $1 AND last_seen < now() - ($2::float8 * interval '1 millisecond')",
        [s.app, s.ttlMs],
      );
    }
  }
  for (const d of ctx.sessionDeletes.values())
    await c.query('DELETE FROM aip_sessions WHERE app = $1 AND id = $2', [d.app, d.id]);
}

async function loadAll(ctx) {
  await ready();
  await Promise.all(stores.map((s) => s.load(ctx)));
}

async function commitAll(ctx) {
  const dirty = ctx.sessions.size || ctx.sessionDeletes.size || ctx.stores.size;
  if (!dirty) return;
  await tx(async (c) => {
    for (const s of ctx.stores.values()) await s.store.commit(s, c);
    await commitSessions(ctx, c);
  });
}

/** Express middleware: load this app's data before the route, save changes before the response is sent. */
function dataMiddleware({ skip = (req) => req.path === '/health' } = {}) {
  return (req, res, next) => {
    if (skip(req)) return next();
    const ctx = newContext();
    als.run(ctx, () => {
      loadAll(ctx).then(() => {
        const end = res.end;
        let ending = false;
        res.end = function patchedEnd(...args) {
          if (ending) return end.apply(res, args);
          ending = true;
          commitAll(ctx).then(
            () => end.apply(res, args),
            (err) => {
              console.error('[db] save failed:', err.message);
              if (res.headersSent) return end.apply(res, args);
              res.statusCode = 500;
              res.removeHeader('content-length');
              res.setHeader('content-type', 'application/json; charset=utf-8');
              return end.call(res, JSON.stringify({ error: 'Could not save your changes. Please try again.' }));
            },
          );
          return res;
        };
        next();
      }, next);
    });
  };
}

/** Run work after the response with its own data context. On Vercel the function stays alive until it ends. */
function runInBackground(fn) {
  const p = (async () => {
    const ctx = newContext();
    await als.run(ctx, async () => {
      await loadAll(ctx);
      await fn();
    });
    await commitAll(ctx);
  })().catch((e) => console.error('[background]', e.message));
  keepAlive(p);
  return p;
}

/** Tell Vercel to keep the function running until this promise settles. Harmless elsewhere. */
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

module.exports = {
  createStore,
  createSessions,
  dataMiddleware,
  runInBackground,
  keepAlive,
  query,
  tx,
  ready,
  hasDatabase: () => Boolean(dbUrl()),
};
