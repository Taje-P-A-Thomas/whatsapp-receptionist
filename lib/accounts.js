// Sign-in accounts for the demo apps, kept in each app's own Postgres database (tables aip_users
// and aip_auth_sessions in lib/db.js). Email + password accounts, a one-tap shared demo account,
// and owner accounts named in OWNER_EMAILS (or ADMIN_EMAILS).
// - Passwords are hashed with scrypt and a random salt per user, and checked in constant time.
// - A session is a random 32-byte token the browser sends as "Authorization: Bearer <token>". Only
//   its SHA-256 hash is stored, so a copy of the database can't be used to sign in. Sessions last
//   30 days (the shared demo account's 1 day).
// - Passwords and tokens are never logged.
// The HTTP side (routes, middleware, sign-in limits) is in lib/account-routes.js.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { query } = require('./db');

const scrypt =
  /** @type {(pw: string, salt: Buffer, len: number, opts: import('node:crypto').ScryptOptions) => Promise<Buffer>} */ (
    promisify(crypto.scrypt)
  );
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LEN = 64;
const SESSION_DAYS = 30;
const DEMO_SESSION_DAYS = 1;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 200;
const NAME_MAX = 60;
const EMAIL_MAX = 254;
/** Stands in for a missing user, so a wrong email takes as long to answer as a wrong password. */
const DUMMY_HASH = `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(KEY_LEN).toString('base64')}`;

/**
 * An error the routes answer with as is (status + message).
 * @param {number} status
 * @param {string} message
 * @param {string} [code]
 */
const fail = (status, message, code) => Object.assign(new Error(message), { status, code, expose: true });

/**
 * scrypt hash of a password with a new random salt, as "scrypt$N$r$p$salt$hash".
 * @param {string} password
 */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_LEN, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

/**
 * True when the password matches the stored hash (compared in constant time).
 * @param {string} password
 * @param {string} stored
 */
async function verifyPassword(password, stored) {
  const [kind, n, r, p, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

/** @param {string} token */
const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');

/** The owner emails from OWNER_EMAILS or ADMIN_EMAILS (comma separated), lower case. */
function ownerEmails() {
  return new Set(
    `${process.env.OWNER_EMAILS || ''},${process.env.ADMIN_EMAILS || ''}`
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * The account as the app sees it, from its database row.
 * @param {Pick<UserRow, 'id' | 'email' | 'name' | 'role' | 'created_at'>} row
 * @returns {Account}
 */
function toAccount(row) {
  /** @type {Account['role']} */
  const role = row.role === 'demo' ? 'demo' : ownerEmails().has(row.email.toLowerCase()) ? 'owner' : 'member';
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role,
    // Members keep their work in their own workspace; the owner and the demo use the shared demo data.
    workspace: role === 'member' ? row.id : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Checks and tidies sign-up or sign-in details. Throws a 400 with a clear message.
 * @param {unknown} body
 * @param {{ creating?: boolean }} [opts]
 */
function cleanDetails(body, { creating = false } = {}) {
  const b = /** @type {{ email?: unknown, password?: unknown, name?: unknown }} */ (body || {});
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const password = typeof b.password === 'string' ? b.password : '';
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '';
  if (!email) throw fail(400, 'Enter your email address.', 'email_required');
  if (email.length > EMAIL_MAX || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw fail(400, 'That email address doesn’t look right.', 'email_invalid');
  if (!password) throw fail(400, 'Enter your password.', 'password_required');
  if (password.length > PASSWORD_MAX) throw fail(400, `Passwords can be up to ${PASSWORD_MAX} characters.`);
  if (creating && password.length < PASSWORD_MIN)
    throw fail(400, `Use at least ${PASSWORD_MIN} characters for your password.`, 'password_short');
  if (creating && email.endsWith('.demo')) throw fail(400, 'That email address is reserved.', 'email_invalid');
  return { email, password, name };
}

/**
 * Creates a member account. Throws 409 when the email already has one.
 * @param {string} app
 * @param {unknown} body  { email, password, name? }
 * @returns {Promise<Account>}
 */
async function signUp(app, body) {
  const { email, password, name } = cleanDetails(body, { creating: true });
  const hash = await hashPassword(password);
  /** @type {import('pg').QueryResult<UserRow>} */
  const { rows } = await query(
    `INSERT INTO aip_users (id, app, email, name, password_hash, role, last_sign_in)
     VALUES ($1, $2, $3, $4, $5, 'member', now())
     ON CONFLICT (app, lower(email)) DO NOTHING
     RETURNING id, email, name, role, created_at`,
    [crypto.randomUUID(), app, email, name, hash],
  );
  if (!rows[0]) throw fail(409, 'There is already an account with that email. Sign in instead.', 'email_taken');
  return toAccount(rows[0]);
}

/**
 * Checks an email and password. Throws 401 (the same message whether the email or password was wrong).
 * @param {string} app
 * @param {unknown} body  { email, password }
 * @returns {Promise<Account>}
 */
async function signIn(app, body) {
  const { email, password } = cleanDetails(body);
  /** @type {import('pg').QueryResult<UserRow>} */
  const { rows } = await query(
    `SELECT id, email, name, role, password_hash, created_at FROM aip_users
     WHERE app = $1 AND lower(email) = $2 AND role = 'member'`,
    [app, email],
  );
  const ok = await verifyPassword(password, rows[0] ? rows[0].password_hash : DUMMY_HASH);
  if (!rows[0] || !ok) throw fail(401, 'That email and password don’t match an account.', 'wrong_password');
  await query('UPDATE aip_users SET last_sign_in = now() WHERE id = $1', [rows[0].id]);
  return toAccount(rows[0]);
}

/**
 * The shared demo account (created the first time). It can't be signed into with a password.
 * @param {string} app
 * @returns {Promise<Account>}
 */
async function demoAccount(app) {
  /** @type {import('pg').QueryResult<UserRow>} */
  const { rows } = await query(
    `INSERT INTO aip_users (id, app, email, name, password_hash, role, last_sign_in)
     VALUES ($1, $2, $3, 'Demo visitor', 'demo:no-password', 'demo', now())
     ON CONFLICT (app, lower(email)) DO UPDATE SET last_sign_in = now()
     RETURNING id, email, name, role, created_at`,
    [crypto.randomUUID(), app, `visitor@${app}.demo`],
  );
  return toAccount(rows[0]);
}

/**
 * Starts a session and returns its token (shown to the browser once; only its hash is kept).
 * @param {Account} account
 */
async function startSession(account) {
  const token = crypto.randomBytes(32).toString('base64url');
  const days = account.role === 'demo' ? DEMO_SESSION_DAYS : SESSION_DAYS;
  await query(
    `INSERT INTO aip_auth_sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + ($3::int * interval '1 day'))`,
    [tokenHash(token), account.id, days],
  );
  if (Math.random() < 0.05) query('DELETE FROM aip_auth_sessions WHERE expires_at < now()').catch(() => {});
  return token;
}

/**
 * The account a session token belongs to, or null when the token is unknown or has expired.
 * @param {string} app
 * @param {string} token
 * @returns {Promise<Account | null>}
 */
async function accountForToken(app, token) {
  if (!token || token.length > 200) return null;
  /** @type {import('pg').QueryResult<UserRow>} */
  const { rows } = await query(
    `SELECT u.id, u.email, u.name, u.role, u.created_at FROM aip_auth_sessions s
     JOIN aip_users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.app = $2`,
    [tokenHash(token), app],
  );
  return rows[0] ? toAccount(rows[0]) : null;
}

/**
 * Ends one session (signing out). Unknown tokens are ignored.
 * @param {string} token
 */
async function endSession(token) {
  if (token) await query('DELETE FROM aip_auth_sessions WHERE token_hash = $1', [tokenHash(token)]);
}

/**
 * Deletes a member's account after checking their password (its sessions go with it).
 * The caller deletes the work saved in their workspace.
 * @param {string} app
 * @param {Account} account
 * @param {unknown} password
 */
async function deleteAccount(app, account, password) {
  if (account.role === 'demo') throw fail(403, 'The shared demo account can’t be deleted.', 'demo_account');
  /** @type {import('pg').QueryResult<{ password_hash: string }>} */
  const { rows } = await query('SELECT password_hash FROM aip_users WHERE id = $1 AND app = $2', [account.id, app]);
  const ok = rows[0] && typeof password === 'string' && (await verifyPassword(password, rows[0].password_hash));
  if (!ok) throw fail(401, 'Enter your current password to delete the account.', 'wrong_password');
  await query('DELETE FROM aip_users WHERE id = $1 AND app = $2', [account.id, app]);
}

/**
 * For the owner: how many people have accounts, and the newest few.
 * @param {string} app
 * @param {number} [limit]
 */
async function memberSummary(app, limit = 20) {
  /** @type {import('pg').QueryResult<{ email: string, name: string, created_at: Date, last_sign_in: Date | null }>} */
  const recent = await query(
    `SELECT email, name, created_at, last_sign_in FROM aip_users WHERE app = $1 AND role = 'member'
     ORDER BY created_at DESC LIMIT $2`,
    [app, limit],
  );
  /** @type {import('pg').QueryResult<{ members: string, active: string }>} */
  const counts = await query(
    `SELECT count(*) AS members,
            count(*) FILTER (WHERE last_sign_in > now() - interval '7 days') AS active
     FROM aip_users WHERE app = $1 AND role = 'member'`,
    [app],
  );
  return {
    members: Number(counts.rows[0].members),
    activeThisWeek: Number(counts.rows[0].active),
    recent: recent.rows.map((r) => ({
      email: r.email,
      name: r.name,
      createdAt: new Date(r.created_at).toISOString(),
      lastSignIn: r.last_sign_in ? new Date(r.last_sign_in).toISOString() : null,
    })),
  };
}

module.exports = {
  PASSWORD_MIN,
  hashPassword,
  verifyPassword,
  tokenHash,
  ownerEmails,
  toAccount,
  cleanDetails,
  signUp,
  signIn,
  demoAccount,
  startSession,
  accountForToken,
  endSession,
  deleteAccount,
  memberSummary,
};
