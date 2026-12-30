// Saved data for the demo apps, kept in Postgres (Neon on Vercel).
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
//
// Each app keeps the same simple shape it always had: `db.data.bookings`, `db.push('bookings', b)`,
// `db.save()`. Behind that, every list item is its own row in one shared table (aip_items), so two
// visitors saving at the same moment don't overwrite each other. On Vercel many requests can run in
// the same instance at once, so the data for each request lives in its own context (AsyncLocalStorage):
//   app.use(dataMiddleware())   loads the app's data before each request and saves what changed
//                               just before the response goes out.
//   runInBackground(fn)         runs work after the response (e.g. a call summary) with its own context,
//                               and keeps the Vercel function alive until it's done (waitUntil).
// Accounts: a signed-in member (lib/accounts.js) works in their own workspace. The collections a
// store lists in opts.perAccount are then loaded from and saved to that workspace only (rows keyed
// "<store>:user:<user id>", see lib/context.js), so their work is kept and nobody else can see it.
// Signed-out visitors, the demo account and the owner use the shared demo data, as before.
// The connection itself (pool, TLS settings, tables) is in lib/db.js; chat sessions in lib/sessions.js.
// All tables start with aip_, so this can share a database with other apps.
const crypto = require('node:crypto');
const { query, tx, ready, hasDatabase } = require('./db');
const { stores, workspaceKey, ser, clone, context } = require('./context');
const { createSessions, sessionApps } = require('./sessions');
const { dataMiddleware, runInBackground, keepAlive } = require('./data-middleware');

const DEMO_TZ = process.env.DEMO_TIMEZONE || 'America/Jamaica';

/**
 * A store of lists and values for one app.
 * defaults: { bookings: [], business: {...} }   arrays hold items with an `id`.
 * opts.maps: names of plain objects to save one key per row (e.g. replies keyed by review id).
 * opts.lazy: names of keyed collections that are NOT loaded with every request; use
 *            await db.getItem(coll, id), db.putItem(coll, id, value), db.deleteItem(coll, id).
 *            Lazy collections always live in the shared data (their ids are random, e.g. a bot id).
 * opts.daily: names of lists that start fresh every day (demo reset at midnight, Jamaica time):
 *            items saved before today are removed, except built-in samples (`sample: true`).
 *            Only the shared demo data is reset; a member's own workspace is kept.
 * opts.perAccount: names of collections a signed-in member keeps in their own workspace, or true
 *            for every collection that isn't lazy.
 * @template {object} D
 * @param {string} name
 * @param {D} defaults
 * @param {StoreOptions<D>} [opts]
 * @returns {Store<D>}
 */
function createStore(name, defaults, opts = {}) {
  const maps = new Set(opts.maps || []);
  const lazy = new Set(opts.lazy || []);
  /** @type {string[]} */
  const daily = [...(opts.daily || [])];
  let lastReset = 0;
  /** @type {{ [coll: string]: unknown }} */
  const defaultValues = /** @type {{ [coll: string]: unknown }} */ (defaults);
  /** @type {{ [coll: string]: 'list' | 'map' | 'value' }} */
  const kinds = Object.fromEntries(
    Object.entries(defaultValues).map(([k, v]) => [
      k,
      Array.isArray(v) ? 'list' : /** @type {Set<string>} */ (maps).has(k) ? 'map' : 'value',
    ]),
  );
  /** @type {Set<string>} */
  const perAccount = new Set(
    opts.perAccount === true
      ? Object.keys(kinds).filter((k) => !lazy.has(k))
      : /** @type {string[]} */ (opts.perAccount || []),
  );

  function state() {
    const ctx = context();
    const s = ctx.stores.get(name);
    if (!s) throw new Error(`Store "${name}" was not loaded for this request.`);
    return s;
  }

  /** Clears yesterday's visitor items from the shared demo data (at most every 5 minutes per instance). */
  async function dailyReset() {
    if (!daily.length || Date.now() - lastReset < 5 * 60e3) return;
    lastReset = Date.now();
    await query(
      `DELETE FROM aip_items WHERE app = $1 AND coll = ANY($2)
         AND updated_at < (((now() AT TIME ZONE $3)::date)::timestamp AT TIME ZONE $3)
         AND NOT (data @> '{"sample":true}'::jsonb)`,
      [name, daily, DEMO_TZ],
    ).catch((/** @type {Error} */ e) => {
      lastReset = 0;
      console.error('[db] daily reset failed:', e.message);
    });
  }

  /** @param {StoreRequestContext} ctx */
  async function load(ctx) {
    await dailyReset();
    const own = ctx.workspace ? [...perAccount] : [];
    /** @type {{ [coll: string]: string }} */
    const keys = Object.fromEntries(
      Object.keys(kinds).map((k) => [k, own.includes(k) ? workspaceKey(name, ctx.workspace) : name]),
    );
    /** @typedef {import('pg').QueryResult<{ coll: string, id: string, data: unknown }>} ItemRows */
    const [shared, mine] = /** @type {[ItemRows, ItemRows | null]} */ (
      await Promise.all([
        query('SELECT coll, id, data FROM aip_items WHERE app = $1 AND NOT (coll = ANY($2)) ORDER BY seq DESC', [
          name,
          [...lazy, ...own],
        ]),
        own.length
          ? query('SELECT coll, id, data FROM aip_items WHERE app = $1 AND coll = ANY($2) ORDER BY seq DESC', [
              workspaceKey(name, ctx.workspace),
              own,
            ])
          : Promise.resolve(null),
      ])
    );
    /** @type {LoadedStore['data']} */
    const data = {};
    /** @type {LoadedStore['snap']} */
    const snap = {};
    for (const [k, kind] of Object.entries(kinds)) {
      data[k] = kind === 'list' ? [] : kind === 'map' ? {} : clone(defaultValues[k]);
      snap[k] = new Map();
    }
    for (const r of [...shared.rows, ...(mine ? mine.rows : [])]) {
      const kind = kinds[r.coll];
      if (!kind) continue;
      if (kind === 'list') /** @type {unknown[]} */ (data[r.coll]).push(r.data);
      else if (kind === 'map') /** @type {{ [id: string]: unknown }} */ (data[r.coll])[r.id] = r.data;
      else data[r.coll] = r.data;
      snap[r.coll].set(r.id, ser(r.data));
    }
    ctx.stores.set(name, { store: api, data, snap, keys, pushed: new Set(), limits: {}, lazyOps: [] });
  }

  /**
   * What changed in this request's data, as rows to add, update and delete (each with its row key).
   * @param {LoadedStore} s
   */
  function changes(s) {
    /** @type {RowChange[]} */
    const ups = [];
    /** @type {RowChange[]} */
    const updates = [];
    /** @type {RowChange[]} */
    const deletes = [];
    for (const [coll, kind] of Object.entries(kinds)) {
      const key = s.keys[coll];
      const snap = s.snap[coll];
      const cur = s.data[coll];
      if (kind === 'list') {
        if (!Array.isArray(cur)) continue;
        const seen = new Set();
        /** @type {RowChange[]} */
        const fresh = [];
        for (const entry of cur) {
          if (!entry || typeof entry !== 'object') continue;
          const item = /** @type {{ id?: unknown }} */ (entry);
          if (item.id === undefined || item.id === null) item.id = crypto.randomUUID();
          const id = String(item.id);
          if (seen.has(id)) continue;
          seen.add(id);
          const json = ser(item);
          if (s.pushed.has(`${coll}\u0000${id}`) || !snap.has(id)) fresh.push({ key, coll, id, data: json });
          else if (snap.get(id) !== json) updates.push({ key, coll, id, data: json });
        }
        for (const id of snap.keys()) if (!seen.has(id)) deletes.push({ key, coll, id });
        ups.push(...fresh.map((f, i) => ({ ...f, order: i })));
      } else if (kind === 'map') {
        /** @type {{ [id: string]: unknown }} */
        const obj = cur && typeof cur === 'object' ? /** @type {{ [id: string]: unknown }} */ (cur) : {};
        for (const [id, v] of Object.entries(obj)) {
          if (v === undefined) continue;
          const json = ser(v);
          if (!snap.has(id)) ups.push({ key, coll, id, data: json, order: 0 });
          else if (snap.get(id) !== json) updates.push({ key, coll, id, data: json });
        }
        for (const id of snap.keys()) if (!(id in obj) || obj[id] === undefined) deletes.push({ key, coll, id });
      } else {
        const json = ser(cur);
        if (snap.get('_') !== json) ups.push({ key, coll, id: '_', data: json, order: 0 });
      }
    }
    return { ups, updates, deletes };
  }

  /**
   * Save what changed in this request's data.
   * @param {LoadedStore} s
   * @param {DbClient} c
   */
  async function commit(s, c) {
    const { ups, updates, deletes } = changes(s);
    if (ups.length) {
      // Newer items get higher sequence numbers, so the front of each list loads first.
      const { rows } = await c.query("SELECT nextval('aip_seq') AS v FROM generate_series(1, $1)", [ups.length]);
      const seqs = rows.map((/** @type {{ v: string }} */ r) => Number(r.v)).sort((a, b) => b - a);
      const ordered = [...ups].sort((a, b) =>
        a.coll === b.coll ? (a.order || 0) - (b.order || 0) : a.coll < b.coll ? -1 : 1,
      );
      ordered.forEach((u, i) => {
        u.seq = seqs[i];
      });
      await c.query(
        `INSERT INTO aip_items (app, coll, id, seq, data)
         SELECT x.key, x.coll, x.id, x.seq, x.data::jsonb FROM jsonb_to_recordset($1::jsonb) AS x(key text, coll text, id text, seq bigint, data text)
         ON CONFLICT (app, coll, id) DO UPDATE SET data = EXCLUDED.data, seq = EXCLUDED.seq, updated_at = now()`,
        [JSON.stringify(ordered.map(({ key, coll, id, seq, data }) => ({ key, coll, id, seq, data })))],
      );
    }
    if (updates.length) {
      await c.query(
        `UPDATE aip_items t SET data = x.data::jsonb, updated_at = now()
         FROM jsonb_to_recordset($1::jsonb) AS x(key text, coll text, id text, data text)
         WHERE t.app = x.key AND t.coll = x.coll AND t.id = x.id`,
        [JSON.stringify(updates)],
      );
    }
    if (deletes.length) {
      await c.query(
        `DELETE FROM aip_items t USING jsonb_to_recordset($1::jsonb) AS x(key text, coll text, id text)
         WHERE t.app = x.key AND t.coll = x.coll AND t.id = x.id`,
        [JSON.stringify(deletes)],
      );
    }
    // Keep lists at their size limit even when two instances added items at the same time.
    for (const [coll, limit] of Object.entries(s.limits)) {
      await c.query(
        `DELETE FROM aip_items WHERE app = $1 AND coll = $2 AND seq < (
           SELECT seq FROM aip_items WHERE app = $1 AND coll = $2 ORDER BY seq DESC OFFSET $3 LIMIT 1)`,
        [s.keys[coll], coll, limit - 1],
      );
    }
    for (const op of s.lazyOps) await op(c);
  }

  /** @type {Store<D>} */
  const api = {
    name,
    load,
    commit,
    /** This request's data. Read and change it like a normal object; changes are saved at the end. */
    get data() {
      // load() builds the data with the same keys as `defaults`, filled from the saved rows.
      return /** @type {D} */ (state().data);
    },
    /** True when this request works in a signed-in member's own workspace. */
    get inWorkspace() {
      return Boolean(context().workspace) && perAccount.size > 0;
    },
    /** Kept for the old API: saving happens automatically at the end of the request. */
    save() {},
    /** Add to the front of a list and keep only the newest `limit` items. */
    push(listName, item, limit = 200) {
      const s = state();
      const list = /** @type {unknown[]} */ (s.data[listName]);
      const row = /** @type {{ id?: unknown }} */ (item);
      if (row.id === undefined || row.id === null) row.id = crypto.randomUUID();
      list.unshift(item);
      if (list.length > limit) list.length = limit;
      s.pushed.add(`${listName}\u0000${row.id}`);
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
    /**
     * Read one list item from a member's workspace (or the shared data when `workspace` is null),
     * whoever makes this request: for public endpoints such as a chatbot widget, which look up an
     * item by its random id. Never use it with a workspace taken from the request.
     */
    async getFrom(workspace, coll, id) {
      const { rows } = await query('SELECT data FROM aip_items WHERE app = $1 AND coll = $2 AND id = $3', [
        workspaceKey(name, workspace),
        coll,
        String(id),
      ]);
      return rows[0] ? rows[0].data : null;
    },
    /** Update one existing list item in a workspace (see getFrom) when the request finishes. */
    updateIn(workspace, coll, id, value) {
      const json = ser(value);
      state().lazyOps.push((c) =>
        c.query('UPDATE aip_items SET data = $4::jsonb, updated_at = now() WHERE app = $1 AND coll = $2 AND id = $3', [
          workspaceKey(name, workspace),
          coll,
          String(id),
          json,
        ]),
      );
    },
  };
  stores.push(/** @type {Store<object>} */ (/** @type {unknown} */ (api)));
  return api;
}

/**
 * Deletes everything a member saved in their own workspace, in every store and session list of
 * this app (when they delete their account).
 * @param {string} userId
 */
async function deleteWorkspace(userId) {
  const keys = [...stores.map((s) => s.name), ...sessionApps].map((n) => workspaceKey(n, userId));
  await tx(async (c) => {
    await c.query('DELETE FROM aip_items WHERE app = ANY($1)', [keys]);
    await c.query('DELETE FROM aip_sessions WHERE app = ANY($1)', [keys]);
  });
}

/** The workspace this request works in: a signed-in member's user id, or null for the shared demo data. */
const currentWorkspace = () => context().workspace;

module.exports = {
  createStore,
  createSessions,
  deleteWorkspace,
  currentWorkspace,
  dataMiddleware,
  runInBackground,
  keepAlive,
  query,
  tx,
  ready,
  hasDatabase,
};
