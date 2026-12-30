// Chat or call sessions for one app, one row each in aip_sessions, so a conversation carries on
// whichever Vercel instance answers the next message. lib/store.js loads and saves them with the
// rest of a request's data (createSessions is also exported from there).
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
const { query } = require('./db');
const { context, workspaceKey, ser } = require('./context');

/** Every app id createSessions() was called with, so deleting an account can clear its sessions. */
/** @type {Set<string>} */
const sessionApps = new Set();

/**
 * ttlMs: sessions idle for longer are treated as gone and cleaned up now and then (null = keep).
 * perAccount: when a signed-in member makes the request, their sessions are kept in their own
 *   workspace (never shared, never expired), e.g. the documents a member uploaded.
 * @template S
 * @param {string} app
 * @param {{ ttlMs?: number | null, perAccount?: boolean }} [opts]
 * @returns {Sessions<S>}
 */
function createSessions(app, { ttlMs = 2 * 60 * 60 * 1000, perAccount = false } = {}) {
  sessionApps.add(app);
  /** The row key and expiry for this request: a member's own workspace, or the shared sessions. */
  function scope() {
    const ctx = context();
    const ws = perAccount ? ctx.workspace : null;
    return { ctx, app: workspaceKey(app, ws), ttl: ws ? null : ttlMs };
  }
  /** @param {string} rowApp @param {string} id */
  const key = (rowApp, id) => `${rowApp}\u0000${id}`;
  return {
    async get(id) {
      if (!id) return null;
      const { ctx, app: rowApp, ttl } = scope();
      const k = key(rowApp, String(id));
      if (ctx.sessionDeletes.has(k)) return null;
      const held = ctx.sessions.get(k);
      if (held) return /** @type {S} */ (held.obj);
      const fresh = ttl ? `AND last_seen > now() - ($3::float8 * interval '1 millisecond')` : '';
      const params = ttl ? [rowApp, String(id), ttl] : [rowApp, String(id)];
      const { rows } = await query(`SELECT data FROM aip_sessions WHERE app = $1 AND id = $2 ${fresh}`, params);
      if (!rows[0]) return null;
      /** @type {S} */
      const obj = rows[0].data;
      ctx.sessions.set(k, { app: rowApp, id: String(id), obj, json: ser(obj), ttlMs: ttl });
      return obj;
    },
    set(id, obj) {
      const { ctx, app: rowApp, ttl } = scope();
      const k = key(rowApp, String(id));
      ctx.sessionDeletes.delete(k);
      ctx.sessions.set(k, { app: rowApp, id: String(id), obj, json: null, ttlMs: ttl });
      return obj;
    },
    delete(id) {
      if (!id) return;
      const { ctx, app: rowApp } = scope();
      const k = key(rowApp, String(id));
      ctx.sessions.delete(k);
      ctx.sessionDeletes.set(k, { app: rowApp, id: String(id) });
    },
    /** Removes and returns shared sessions idle for longer than `ms` (e.g. phone calls left open). */
    async takeIdle(ms, limit = 10) {
      const { rows } = await query(
        `DELETE FROM aip_sessions WHERE (app, id) IN (
           SELECT app, id FROM aip_sessions WHERE app = $1 AND last_seen < now() - ($2::float8 * interval '1 millisecond') LIMIT $3)
         RETURNING data`,
        [app, ms, limit],
      );
      return rows.map((r) => /** @type {S} */ (r.data));
    },
  };
}

/**
 * Saves the sessions a request changed (inside its transaction).
 * @param {StoreRequestContext} ctx
 * @param {DbClient} c
 */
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

module.exports = { createSessions, commitSessions, sessionApps };
