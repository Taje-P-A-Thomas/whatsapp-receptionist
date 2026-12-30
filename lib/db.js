// The Postgres connection shared by the demo apps (Neon on Vercel): the connection pool, the aip_*
// tables and two small helpers, query() and tx(). lib/store.js builds the app data on top of this,
// and lib/accounts.js keeps the sign-in accounts (aip_users, aip_auth_sessions).
// aip_items.app holds the store's name for the shared demo data, or "<store>:user:<user id>" for the
// items a signed-in account keeps in its own workspace (see workspaceKey() in lib/store.js).
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
// Settings: DATABASE_URL (Neon's pooled connection string). POSTGRES_URL also works.
const pg = require('pg');

/** @type {import('pg').Pool | null} */
let pool = null;
/** @type {Promise<void> | null} */
let readyP = null;

/** @type {Partial<typeof import('@vercel/functions')>} */
let vercel = {};
try {
  vercel = require('@vercel/functions');
} catch {
  /* not installed: fine outside Vercel */
}

/** @returns {string} the database connection string from the environment, or '' when none is set */
function dbUrl() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Connection settings for a database URL.
 * - A local database (localhost / 127.0.0.1, as in tests and CI) connects without TLS.
 * - `sslmode=disable` in the URL also connects without TLS, for a private database you trust.
 * - Anything else (Neon and other hosted Postgres) uses TLS with the server's certificate checked,
 *   so a man-in-the-middle can't pose as the database. Neon's certificates are publicly trusted,
 *   so no extra certificate file is needed. The sslmode in the URL is taken out because pg would
 *   otherwise let it replace these settings (and warn that its meaning is changing).
 * @param {string} url
 * @returns {{ connectionString: string, ssl: false | { rejectUnauthorized: true } }}
 */
function poolConfig(url) {
  let parsed = null;
  try {
    parsed = new URL(url);
  } catch {
    /* not a URL (e.g. a key=value string): leave it to pg as written */
  }
  const mode = parsed ? parsed.searchParams.get('sslmode') : null;
  const local = parsed ? LOCAL_HOSTS.has(parsed.hostname) : /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  if (local || mode === 'disable') return { connectionString: url, ssl: false };
  if (parsed && mode !== null) {
    parsed.searchParams.delete('sslmode');
    return { connectionString: parsed.toString(), ssl: { rejectUnauthorized: true } };
  }
  return { connectionString: url, ssl: { rejectUnauthorized: true } };
}

/** @returns {import('pg').Pool} */
function getPool() {
  if (pool) return pool;
  const url = dbUrl();
  if (!url) {
    throw Object.assign(
      new Error(
        'DATABASE_URL is not set on the server. Add your Neon connection string in Vercel → Settings → Environment Variables.',
      ),
      { status: 503 },
    );
  }
  pool = new pg.Pool({
    ...poolConfig(url),
    // Serverless: a few connections per instance, idle ones let go. The first query after Neon has
    // gone to sleep can take a few seconds while it wakes.
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 20_000,
  });
  pool.on('error', (/** @type {Error} */ e) => console.warn(`[db] idle connection error: ${e.message}`));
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
);
CREATE TABLE IF NOT EXISTS aip_users (
  id            TEXT PRIMARY KEY,
  app           TEXT NOT NULL,
  email         TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'demo')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sign_in  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS aip_users_email_idx ON aip_users (app, lower(email));
CREATE TABLE IF NOT EXISTS aip_auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES aip_users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS aip_auth_sessions_user_idx ON aip_auth_sessions (user_id);`;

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

/**
 * Run one SQL statement (after the tables exist). Give the row shape with a type on the result,
 * e.g. `/** @type {import('pg').QueryResult<{ data: Booking }>} *\/ const r = await query(...)`.
 * @template {import('pg').QueryResultRow} [R=import('pg').QueryResultRow]
 * @param {string} text
 * @param {unknown[]} [params]
 * @returns {Promise<import('pg').QueryResult<R>>}
 */
async function query(text, params = []) {
  await ready();
  return getPool().query(text, params);
}

/**
 * Run fn inside one transaction: committed when it resolves, rolled back when it throws.
 * @template T
 * @param {(c: DbClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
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

module.exports = { dbUrl, poolConfig, getPool, ready, query, tx, hasDatabase: () => Boolean(dbUrl()) };
